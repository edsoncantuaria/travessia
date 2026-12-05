import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getPrisma } from "./db.js";
import { parseNdjson } from "./canonical.js";
import { readPlan } from "./plan.js";
import type { MigrationPlan, TableMapping } from "./plan.js";
import { validateTable } from "./validate.js";
import type { AcceptedRow, AlertRecord } from "./validate.js";

export interface LoadOptions {
  extractDir: string;
  dbUrl?: string;
  actor?: string;
}

export interface LoadSummaryTable {
  sourceTable: string;
  targetTable: string;
  rowsRead: number;
  rowsLoaded: number;
  rowsRejected: number;
  rowsAlerted: number;
  durationMs: number;
  status: string;
}

export interface LoadSummary {
  migrationRunId: string;
  sourceFile: string;
  sourceHash: string;
  status: string;
  tables: LoadSummaryTable[];
  totalRead: number;
  totalLoaded: number;
  totalRejected: number;
  totalAlerted: number;
  startedAt: string;
  finishedAt: string;
}

interface ManifestFile {
  format: string;
  source: { fileName: string; filePath: string; fileSize: number; sha256: string };
  planFile: string;
  tables: Array<{ sourceTable: string; targetTable: string; ndjsonFile: string; rowCount: number; columns: string[] }>;
}

function deterministicRunId(sourceHash: string, planHash: string): string {
  return `run_${crypto.createHash("sha256").update(sourceHash + ":" + planHash).digest("hex").slice(0, 20)}`;
}

function loadManifest(extractDir: string): ManifestFile {
  return JSON.parse(fs.readFileSync(path.join(extractDir, "manifest.json"), "utf8")) as ManifestFile;
}

function loadPlanFromExtract(extractDir: string): MigrationPlan {
  const planPath = path.join(extractDir, "mapping.yml");
  if (fs.existsSync(planPath)) return readPlan(planPath);
  throw new Error(`mapping.yml não encontrado em ${extractDir}`);
}

function getSourceKeysFromExtract(extractDir: string, manifest: ManifestFile, plan: MigrationPlan): Record<string, Set<string>> {
  const keys: Record<string, Set<string>> = {};
  for (const tableMap of plan.tables) {
    const entry = manifest.tables.find((t) => t.sourceTable === tableMap.sourceTable);
    if (!entry) continue;
    const ndjson = fs.readFileSync(path.join(extractDir, entry.ndjsonFile), "utf8");
    const rows = parseNdjson(ndjson);
    const set = new Set<string>();
    for (const row of rows) {
      const v = row[tableMap.sourcePrimaryKey];
      if (v !== null && v !== undefined) set.add(String(v));
    }
    keys[tableMap.sourceTable] = set;
  }
  return keys;
}

export async function loadExtract(options: LoadOptions): Promise<LoadSummary> {
  const extractDir = path.resolve(options.extractDir);
  const manifest = loadManifest(extractDir);
  const plan = loadPlanFromExtract(extractDir);
  const actor = options.actor ?? "sistema";
  const prisma = getPrisma();
  const planHash = crypto.createHash("sha256").update(JSON.stringify(plan)).digest("hex");
  const runId = deterministicRunId(manifest.source.sha256, planHash);
  const startedAt = new Date();

  await prisma.migrationRun.upsert({
    where: { id: runId },
    update: {
      sourceFile: manifest.source.fileName,
      sourceHash: manifest.source.sha256,
      sourceSize: manifest.source.fileSize,
      startedAt,
      status: "running",
      mode: "load",
      manifestJson: JSON.stringify(manifest),
      mappingJson: JSON.stringify(plan),
      finishedAt: null,
      notes: null,
    },
    create: {
      id: runId,
      sourceFile: manifest.source.fileName,
      sourceHash: manifest.source.sha256,
      sourceSize: manifest.source.fileSize,
      startedAt,
      status: "running",
      mode: "load",
      manifestJson: JSON.stringify(manifest),
      mappingJson: JSON.stringify(plan),
    },
  });
  // idempotência: divergências da run serão recalculadas no verify; limpa só as desta run
  await prisma.divergence.deleteMany({ where: { migrationRunId: runId } });

  await prisma.auditEvent.create({
    data: {
      migrationRunId: runId,
      actor,
      action: "LOAD_INICIADO",
      entityType: "migration_run",
      entityId: runId,
      detail: `Carga iniciada a partir de ${manifest.source.fileName}`,
    },
  });

  // Para decisões de FK: usa as chaves da ORIGEM (não apenas as já carregadas).
  // Isso evita cascata: um produto com alerta ainda existe na origem e pode ser referenciado.
  const sourceKeys = getSourceKeysFromExtract(extractDir, manifest, plan);
  const tables: LoadSummaryTable[] = [];
  let totalRead = 0;
  let totalLoaded = 0;
  let totalRejected = 0;
  let totalAlerted = 0;
  let hadFailure = false;

  // Limpa rejeições/alertas pendentes antigos desta run (preserva corrigidos/resolvidos)
  await prisma.rejection.deleteMany({ where: { migrationRunId: runId, status: "pendente" } });
  await prisma.alert.deleteMany({ where: { migrationRunId: runId, status: "aberto" } });

  for (const tableMap of plan.tables.sort((a, b) => a.loadOrder - b.loadOrder)) {
    const entry = manifest.tables.find((t) => t.sourceTable === tableMap.sourceTable);
    if (!entry) continue;
    const ndjson = fs.readFileSync(path.join(extractDir, entry.ndjsonFile), "utf8");
    const rows = parseNdjson(ndjson);
    const t0 = Date.now();

    const result = validateTable(rows, tableMap, { sourceKeys }, entry.columns);

    let loaded = 0;
    let status = "ok";
    try {
      loaded = await upsertAccepted(prisma, runId, tableMap, result.accepted);
    } catch (err) {
      status = "error";
      hadFailure = true;
      await prisma.auditEvent.create({
        data: {
          migrationRunId: runId,
          actor,
          action: "LOAD_TABELA_ERRO",
          entityType: "table",
          entityId: tableMap.targetTable,
          detail: `Erro ao carregar ${tableMap.sourceTable}: ${err instanceof Error ? err.message : String(err)}`,
        },
      });
    }

    // record rejections (outside data transaction; they describe what was NOT loaded)
    if (result.rejected.length > 0) {
      for (const r of result.rejected) {
        const existing = await prisma.rejection.findFirst({
          where: {
            migrationRunId: runId,
            sourceTable: r.sourceTable,
            rowIndex: r.rowIndex,
            ruleCode: r.ruleCode,
            columnName: r.columnName,
          },
        });
        if (!existing) {
          await prisma.rejection.create({
            data: {
              migrationRunId: runId,
              tableName: r.tableName,
              sourceTable: r.sourceTable,
              rowIndex: r.rowIndex,
              sourcePk: r.sourcePk,
              columnName: r.columnName,
              ruleCode: r.ruleCode,
              reason: r.reason,
              rawValue: r.rawValue,
              rowJson: r.rowJson,
              status: "pendente",
            },
          });
        }
      }
    }

    // record alerts for loaded rows
    if (result.alerts.length > 0) {
      await persistAlerts(runId, result.alerts);
    }

    const durationMs = Date.now() - t0;
    const rejectedRowCount = new Set(result.rejected.map((r) => r.rowIndex)).size;
    const alertedRowCount = new Set(result.alerts.map((a) => a.rowIndex)).size;
    const tableStatus = status === "error" ? "error" : rejectedRowCount > 0 ? "partial" : "ok";

    await prisma.tableResult.upsert({
      where: { migrationRunId_tableName: { migrationRunId: runId, tableName: tableMap.targetTable } },
      update: {
        rowsRead: result.rowsRead,
        rowsLoaded: loaded,
        rowsRejected: rejectedRowCount,
        rowsAlerted: alertedRowCount,
        durationMs,
        status: tableStatus,
      },
      create: {
        migrationRunId: runId,
        tableName: tableMap.targetTable,
        sourceTable: tableMap.sourceTable,
        rowsRead: result.rowsRead,
        rowsLoaded: loaded,
        rowsRejected: rejectedRowCount,
        rowsAlerted: alertedRowCount,
        durationMs,
        status: tableStatus,
      },
    });

    await prisma.auditEvent.create({
      data: {
        migrationRunId: runId,
        actor,
        action: "LOAD_TABELA",
        entityType: "table",
        entityId: tableMap.targetTable,
        detail: `${tableMap.sourceTable}: lidas=${result.rowsRead} gravadas=${loaded} rejeitadas=${rejectedRowCount} alertas=${result.alerts.length} (${durationMs}ms)`,
      },
    });

    tables.push({
      sourceTable: tableMap.sourceTable,
      targetTable: tableMap.targetTable,
      rowsRead: result.rowsRead,
      rowsLoaded: loaded,
      rowsRejected: rejectedRowCount,
      rowsAlerted: alertedRowCount,
      durationMs,
      status: tableStatus,
    });
    totalRead += result.rowsRead;
    totalLoaded += loaded;
    totalRejected += rejectedRowCount;
    totalAlerted += alertedRowCount;
  }

  const finishedAt = new Date();
  const finalStatus = hadFailure ? "failed" : "completed";
  await prisma.migrationRun.update({
    where: { id: runId },
    data: { status: finalStatus, finishedAt },
  });

  await prisma.auditEvent.create({
    data: {
      migrationRunId: runId,
      actor,
      action: "LOAD_CONCLUIDO",
      entityType: "migration_run",
      entityId: runId,
      detail: `Carga ${finalStatus}: lidas=${totalRead} gravadas=${totalLoaded} rejeitadas=${totalRejected} alertas=${totalAlerted}`,
    },
  });

  return {
    migrationRunId: runId,
    sourceFile: manifest.source.fileName,
    sourceHash: manifest.source.sha256,
    status: finalStatus,
    tables,
    totalRead,
    totalLoaded,
    totalRejected,
    totalAlerted,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
  };
}

async function persistAlerts(runId: string, alerts: AlertRecord[]): Promise<void> {
  const prisma = getPrisma();
  for (const a of alerts) {
    const existing = await prisma.alert.findFirst({
      where: {
        migrationRunId: runId,
        sourceTable: a.sourceTable,
        rowIndex: a.rowIndex,
        code: a.code,
        columnName: a.columnName,
      },
    });
    if (!existing) {
      await prisma.alert.create({
        data: {
          migrationRunId: runId,
          tableName: a.tableName,
          sourceTable: a.sourceTable,
          rowIndex: a.rowIndex,
          sourcePk: a.sourcePk,
          columnName: a.columnName,
          code: a.code,
          message: a.message,
          rawValue: a.rawValue,
          severity: a.severity,
          rowJson: a.rowJson,
          status: "aberto",
        },
      });
    }
  }
}

async function upsertAccepted(
  prisma: ReturnType<typeof getPrisma>,
  runId: string,
  tableMap: TableMapping,
  accepted: AcceptedRow[],
): Promise<number> {
  if (accepted.length === 0) return 0;
  const BATCH = 200;

  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < accepted.length; i += BATCH) {
      const chunk = accepted.slice(i, i + BATCH);
      await upsertChunk(tx as unknown as ReturnType<typeof getPrisma>, runId, tableMap, chunk);
    }
  }, { timeout: 60_000 });

  return accepted.length;
}

async function upsertChunk(
  prisma: ReturnType<typeof getPrisma>,
  runId: string,
  tableMap: TableMapping,
  rows: AcceptedRow[],
): Promise<void> {
  // Upsert em lote: para cada linha faz upsert via SQL preparado por tabela.
  // Mantém idempotência e preserva linhas já corrigidas (sourceRowHash/confere por idOrigem).
  // Para performance, usamos createMany com skipDuplicates quando possível + updates apenas para existentes.
  switch (tableMap.sourceTable) {
    case "Fornecedores": {
      const existing = await prisma.fornecedor.findMany({ where: { idOrigem: { in: rows.map((r) => r.data.idOrigem as number) } }, select: { idOrigem: true } });
      const existingSet = new Set(existing.map((e) => e.idOrigem));
      const toCreate = rows.filter((r) => !existingSet.has(r.data.idOrigem as number));
      const _toUpdate = rows.filter((r) => existingSet.has(r.data.idOrigem as number));
      if (toCreate.length > 0) {
        await prisma.fornecedor.createMany({
          data: toCreate.map((row) => {
            const d = row.data;
            return {
              idOrigem: d.idOrigem as number,
              nome: d.nome as string,
              cnpj: d.cnpj as string,
              telefone: (d.telefone as string | null) ?? null,
              cidade: (d.cidade as string | null) ?? null,
              sourceRowHash: row.rowHash,
              migrationRunId: runId,
            };
          }),
        });
      }
      // Linhas já existentes não são sobrescritas: preserva correções do usuário e mantém idempotência.
      // (toUpdate intencionalmente ignorado)
      return;
    }
    case "Produtos": {
      const ids = rows.map((r) => r.data.idOrigem as number);
      const existing = await prisma.produto.findMany({ where: { idOrigem: { in: ids } }, select: { idOrigem: true } });
      const existingSet = new Set(existing.map((e) => e.idOrigem));
      const toCreate = rows.filter((r) => !existingSet.has(r.data.idOrigem as number));
      const _toUpdate = rows.filter((r) => existingSet.has(r.data.idOrigem as number));
      if (toCreate.length > 0) {
        await prisma.produto.createMany({
          data: toCreate.map((row) => {
            const d = row.data;
            return {
              idOrigem: d.idOrigem as number,
              codigo: d.codigo as string,
              descricao: d.descricao as string,
              idFornecedor: (d.idFornecedor as number | null) ?? null,
              precoCustoCents: d.precoCustoCents as number,
              precoVendaCents: d.precoVendaCents as number,
              estoque: d.estoque as number,
              unidade: (d.unidade as string | null) ?? null,
              ativo: d.ativo as boolean,
              dataCadastro: (d.dataCadastro as Date | null) ?? null,
              observacao: (d.observacao as string | null) ?? null,
              sourceRowHash: row.rowHash,
              migrationRunId: runId,
            };
          }),
        });
      }
      // Linhas já existentes não são sobrescritas: preserva correções do usuário e mantém idempotência.
      // (toUpdate intencionalmente ignorado)
      return;
    }
    case "Clientes": {
      const ids = rows.map((r) => r.data.idOrigem as number);
      const existing = await prisma.cliente.findMany({ where: { idOrigem: { in: ids } }, select: { idOrigem: true } });
      const existingSet = new Set(existing.map((e) => e.idOrigem));
      const toCreate = rows.filter((r) => !existingSet.has(r.data.idOrigem as number));
      const _toUpdate = rows.filter((r) => existingSet.has(r.data.idOrigem as number));
      if (toCreate.length > 0) {
        await prisma.cliente.createMany({
          data: toCreate.map((row) => {
            const d = row.data;
            return {
              idOrigem: d.idOrigem as number,
              nome: d.nome as string,
              cpf: d.cpf as string,
              telefone: (d.telefone as string | null) ?? null,
              bairro: (d.bairro as string | null) ?? null,
              limiteFiadoCents: d.limiteFiadoCents as number,
              sourceRowHash: row.rowHash,
              migrationRunId: runId,
            };
          }),
        });
      }
      // Linhas já existentes não são sobrescritas: preserva correções do usuário e mantém idempotência.
      // (toUpdate intencionalmente ignorado)
      return;
    }
    case "Vendas": {
      const ids = rows.map((r) => r.data.idOrigem as number);
      const existing = await prisma.venda.findMany({ where: { idOrigem: { in: ids } }, select: { idOrigem: true } });
      const existingSet = new Set(existing.map((e) => e.idOrigem));
      const toCreate = rows.filter((r) => !existingSet.has(r.data.idOrigem as number));
      const _toUpdate = rows.filter((r) => existingSet.has(r.data.idOrigem as number));
      if (toCreate.length > 0) {
        await prisma.venda.createMany({
          data: toCreate.map((row) => {
            const d = row.data;
            return {
              idOrigem: d.idOrigem as number,
              dataVenda: d.dataVenda as Date,
              idCliente: (d.idCliente as number | null) ?? null,
              formaPagamento: d.formaPagamento as string,
              totalCents: d.totalCents as number,
              sourceRowHash: row.rowHash,
              migrationRunId: runId,
            };
          }),
        });
      }
      // Linhas já existentes não são sobrescritas: preserva correções do usuário e mantém idempotência.
      // (toUpdate intencionalmente ignorado)
      return;
    }
    case "ItensVenda": {
      const ids = rows.map((r) => r.data.idOrigem as number);
      const existing = await prisma.itemVenda.findMany({ where: { idOrigem: { in: ids } }, select: { idOrigem: true } });
      const existingSet = new Set(existing.map((e) => e.idOrigem));
      const toCreate = rows.filter((r) => !existingSet.has(r.data.idOrigem as number));
      const _toUpdate = rows.filter((r) => existingSet.has(r.data.idOrigem as number));
      if (toCreate.length > 0) {
        await prisma.itemVenda.createMany({
          data: toCreate.map((row) => {
            const d = row.data;
            return {
              idOrigem: d.idOrigem as number,
              idVenda: d.idVenda as number,
              idProduto: d.idProduto as number,
              quantidade: d.quantidade as number,
              precoUnitCents: d.precoUnitCents as number,
              sourceRowHash: row.rowHash,
              migrationRunId: runId,
            };
          }),
        });
      }
      // Linhas já existentes não são sobrescritas: preserva correções do usuário e mantém idempotência.
      // (toUpdate intencionalmente ignorado)
      return;
    }
    default:
      throw new Error(`Tabela não suportada: ${tableMap.sourceTable}`);
  }
}
