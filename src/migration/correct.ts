import { getPrisma } from "./db.js";
import { readPlan } from "./plan.js";
import { validateTable } from "./validate.js";
import type { MigrationPlan } from "./plan.js";

import path from "node:path";

export interface CorrectionInput {
  rejectionId: number;
  fieldName: string;
  newValue: string;
  reason: string;
  actor: string;
}

export interface CorrectionResult {
  ok: boolean;
  rejectionId: number;
  status: "corrigida" | "rejeitada";
  message: string;
  correctionId?: number;
}

function parseMaybeNumber(value: string): unknown {
  if (value === "") return null;
  if (value === "null") return null;
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  if (/^-?\d+\.\d+$/.test(value)) return Number(value);
  return value;
}

export async function applyCorrection(input: CorrectionInput, extractDir?: string): Promise<CorrectionResult> {
  const prisma = getPrisma();
  const rejection = await prisma.rejection.findUnique({ where: { id: input.rejectionId } });
  if (!rejection) return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: "Rejeição não encontrada." };
  if (rejection.status === "corrigida") {
    return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: "Rejeição já foi corrigida." };
  }

  const row = JSON.parse(rejection.rowJson) as Record<string, unknown>;
  const oldValue = row[input.fieldName] ?? null;
  const newValue = parseMaybeNumber(input.newValue);
  const correctedRow = { ...row, [input.fieldName]: newValue };

  // Load plan
  const run = await prisma.migrationRun.findUnique({ where: { id: rejection.migrationRunId } });
  let plan: MigrationPlan | null = null;
  if (run?.mappingJson) {
    plan = JSON.parse(run.mappingJson) as MigrationPlan;
  } else if (extractDir) {
    plan = readPlan(path.join(path.resolve(extractDir), "mapping.yml"));
  }
  if (!plan) {
    return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: "Plano de mapeamento não encontrado para a execução." };
  }

  const tableMap = plan.tables.find((t) => t.sourceTable === rejection.sourceTable);
  if (!tableMap) {
    return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: `Tabela ${rejection.sourceTable} não encontrada no plano.` };
  }

  // Build context from current DB/source keys
  const context = await buildContextFromDb(plan);

  // For unique check, exclude the current row's old value (it's the one being corrected)
  // We validate this single row
  const columnOrder = Object.keys(row);
  const result = validateTable([correctedRow], tableMap, context, columnOrder);

  if (result.rejected.length > 0) {
    const first = result.rejected[0];
    const correction = await prisma.correction.create({
      data: {
        rejectionId: rejection.id,
        migrationRunId: rejection.migrationRunId,
        fieldName: input.fieldName,
        oldValue: oldValue === null ? null : String(oldValue),
        newValue: input.newValue,
        reason: input.reason,
        actor: input.actor,
        result: "rejeitada",
        resultDetail: first.reason,
      },
    });
    await prisma.auditEvent.create({
      data: {
        migrationRunId: rejection.migrationRunId,
        actor: input.actor,
        action: "CORRECAO_REJEITADA",
        entityType: "rejection",
        entityId: String(rejection.id),
        beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
        afterJson: JSON.stringify({ [input.fieldName]: newValue }),
        detail: `Correção rejeitada: ${first.reason}. Motivo: ${input.reason}`,
      },
    });
    return { ok: false, rejectionId: rejection.id, status: "rejeitada", message: `Correção rejeitada: ${first.reason}`, correctionId: correction.id };
  }

  const accepted = result.accepted[0];

  // Verificação extra de unicidade contra banco (linhas já carregadas)
  const uniqueConflict = await findUniqueConflict(tableMap.sourceTable, accepted.data, rejection.sourcePk);
  if (uniqueConflict) {
    const correction = await prisma.correction.create({
      data: {
        rejectionId: rejection.id,
        migrationRunId: rejection.migrationRunId,
        fieldName: input.fieldName,
        oldValue: oldValue === null ? null : String(oldValue),
        newValue: input.newValue,
        reason: input.reason,
        actor: input.actor,
        result: "rejeitada",
        resultDetail: uniqueConflict,
      },
    });
    await prisma.auditEvent.create({
      data: {
        migrationRunId: rejection.migrationRunId,
        actor: input.actor,
        action: "CORRECAO_REJEITADA",
        entityType: "rejection",
        entityId: String(rejection.id),
        beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
        afterJson: JSON.stringify({ [input.fieldName]: newValue }),
        detail: `Correção rejeitada: ${uniqueConflict}. Motivo: ${input.reason}`,
      },
    });
    return { ok: false, rejectionId: rejection.id, status: "rejeitada", message: `Correção rejeitada: ${uniqueConflict}`, correctionId: correction.id };
  }

  // upsert corrected row
  await upsertCorrectedRow(rejection.migrationRunId, tableMap.sourceTable, accepted.data, accepted.rowHash);

  const correction = await prisma.correction.create({
    data: {
      rejectionId: rejection.id,
      migrationRunId: rejection.migrationRunId,
      fieldName: input.fieldName,
      oldValue: oldValue === null ? null : String(oldValue),
      newValue: input.newValue,
      reason: input.reason,
      actor: input.actor,
      result: "aplicada",
      resultDetail: "Linha reprocessada e carregada com sucesso.",
    },
  });

  await prisma.rejection.update({
    where: { id: rejection.id },
    data: { status: "corrigida" },
  });

  // Update table result counters
  const tr = await prisma.tableResult.findUnique({
    where: { migrationRunId_tableName: { migrationRunId: rejection.migrationRunId, tableName: tableMap.targetTable } },
  });
  if (tr) {
    await prisma.tableResult.update({
      where: { id: tr.id },
      data: { rowsLoaded: tr.rowsLoaded + 1, rowsRejected: Math.max(0, tr.rowsRejected - 1), status: Math.max(0, tr.rowsRejected - 1) === 0 ? "ok" : "partial" },
    });
  }

  await prisma.auditEvent.create({
    data: {
      migrationRunId: rejection.migrationRunId,
      actor: input.actor,
      action: "CORRECAO_APLICADA",
      entityType: "rejection",
      entityId: String(rejection.id),
      beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
      afterJson: JSON.stringify({ [input.fieldName]: newValue }),
      detail: `Correção aplicada em ${rejection.sourceTable}.${input.fieldName}. Motivo: ${input.reason}`,
    },
  });

  return { ok: true, rejectionId: rejection.id, status: "corrigida", message: "Correção aplicada e linha carregada.", correctionId: correction.id };
}

async function buildContextFromDb(plan: MigrationPlan): Promise<{ sourceKeys: Record<string, Set<string>> }> {
  const prisma = getPrisma();
  const sourceKeys: Record<string, Set<string>> = {};
  for (const t of plan.tables) {
    const set = new Set<string>();
    switch (t.sourceTable) {
      case "Fornecedores": {
        const rows = await prisma.fornecedor.findMany({ select: { idOrigem: true } });
        for (const r of rows) set.add(String(r.idOrigem));
        // also include source keys from rejections/original? we need the full source set.
        break;
      }
      case "Produtos": {
        const rows = await prisma.produto.findMany({ select: { idOrigem: true } });
        for (const r of rows) set.add(String(r.idOrigem));
        break;
      }
      case "Clientes": {
        const rows = await prisma.cliente.findMany({ select: { idOrigem: true } });
        for (const r of rows) set.add(String(r.idOrigem));
        break;
      }
      case "Vendas": {
        const rows = await prisma.venda.findMany({ select: { idOrigem: true } });
        for (const r of rows) set.add(String(r.idOrigem));
        break;
      }
      case "ItensVenda": {
        const rows = await prisma.itemVenda.findMany({ select: { idOrigem: true } });
        for (const r of rows) set.add(String(r.idOrigem));
        break;
      }
    }
    sourceKeys[t.sourceTable] = set;
  }

  // Important: FK checks in validation use source keys. The DB has only accepted rows.
  // But for correction we need to allow referencing existing loaded rows too. DB set is right.
  // For unique checks, DB set is also right (it contains loaded values).
  // Also include rejected-but-original values? No - rejected rows weren't loaded.
  // But we must also consider that the corrected row itself might be the "duplicate" of an already loaded one.
  return { sourceKeys };
}

async function upsertCorrectedRow(runId: string, sourceTable: string, d: Record<string, unknown>, rowHash: string): Promise<void> {
  const prisma = getPrisma();
  switch (sourceTable) {
    case "Fornecedores":
      await prisma.fornecedor.upsert({
        where: { idOrigem: d.idOrigem as number },
        update: { nome: d.nome as string, cnpj: d.cnpj as string, telefone: (d.telefone as string | null) ?? null, cidade: (d.cidade as string | null) ?? null, sourceRowHash: rowHash, migrationRunId: runId },
        create: { idOrigem: d.idOrigem as number, nome: d.nome as string, cnpj: d.cnpj as string, telefone: (d.telefone as string | null) ?? null, cidade: (d.cidade as string | null) ?? null, sourceRowHash: rowHash, migrationRunId: runId },
      });
      return;
    case "Produtos":
      await prisma.produto.upsert({
        where: { idOrigem: d.idOrigem as number },
        update: { codigo: d.codigo as string, descricao: d.descricao as string, idFornecedor: (d.idFornecedor as number | null) ?? null, precoCustoCents: d.precoCustoCents as number, precoVendaCents: d.precoVendaCents as number, estoque: d.estoque as number, unidade: (d.unidade as string | null) ?? null, ativo: d.ativo as boolean, dataCadastro: (d.dataCadastro as Date | null) ?? null, observacao: (d.observacao as string | null) ?? null, sourceRowHash: rowHash, migrationRunId: runId },
        create: { idOrigem: d.idOrigem as number, codigo: d.codigo as string, descricao: d.descricao as string, idFornecedor: (d.idFornecedor as number | null) ?? null, precoCustoCents: d.precoCustoCents as number, precoVendaCents: d.precoVendaCents as number, estoque: d.estoque as number, unidade: (d.unidade as string | null) ?? null, ativo: d.ativo as boolean, dataCadastro: (d.dataCadastro as Date | null) ?? null, observacao: (d.observacao as string | null) ?? null, sourceRowHash: rowHash, migrationRunId: runId },
      });
      return;
    case "Clientes":
      await prisma.cliente.upsert({
        where: { idOrigem: d.idOrigem as number },
        update: { nome: d.nome as string, cpf: d.cpf as string, telefone: (d.telefone as string | null) ?? null, bairro: (d.bairro as string | null) ?? null, limiteFiadoCents: d.limiteFiadoCents as number, sourceRowHash: rowHash, migrationRunId: runId },
        create: { idOrigem: d.idOrigem as number, nome: d.nome as string, cpf: d.cpf as string, telefone: (d.telefone as string | null) ?? null, bairro: (d.bairro as string | null) ?? null, limiteFiadoCents: d.limiteFiadoCents as number, sourceRowHash: rowHash, migrationRunId: runId },
      });
      return;
    case "Vendas":
      await prisma.venda.upsert({
        where: { idOrigem: d.idOrigem as number },
        update: { dataVenda: d.dataVenda as Date, idCliente: (d.idCliente as number | null) ?? null, formaPagamento: d.formaPagamento as string, totalCents: d.totalCents as number, sourceRowHash: rowHash, migrationRunId: runId },
        create: { idOrigem: d.idOrigem as number, dataVenda: d.dataVenda as Date, idCliente: (d.idCliente as number | null) ?? null, formaPagamento: d.formaPagamento as string, totalCents: d.totalCents as number, sourceRowHash: rowHash, migrationRunId: runId },
      });
      return;
    case "ItensVenda":
      await prisma.itemVenda.upsert({
        where: { idOrigem: d.idOrigem as number },
        update: { idVenda: d.idVenda as number, idProduto: d.idProduto as number, quantidade: d.quantidade as number, precoUnitCents: d.precoUnitCents as number, sourceRowHash: rowHash, migrationRunId: runId },
        create: { idOrigem: d.idOrigem as number, idVenda: d.idVenda as number, idProduto: d.idProduto as number, quantidade: d.quantidade as number, precoUnitCents: d.precoUnitCents as number, sourceRowHash: rowHash, migrationRunId: runId },
      });
      return;
    default:
      throw new Error(`Tabela não suportada: ${sourceTable}`);
  }
}

async function findUniqueConflict(sourceTable: string, data: Record<string, unknown>, _sourcePk: string | null): Promise<string | null> {
  const prisma = getPrisma();
  const idOrigem = data.idOrigem as number;
  switch (sourceTable) {
    case "Clientes": {
      const cpf = String(data.cpf ?? "");
      const other = await prisma.cliente.findFirst({ where: { cpf, NOT: { idOrigem } } });
      if (other) return `CPF já existe no cadastro: ${cpf} (idOrigem ${other.idOrigem})`;
      return null;
    }
    case "Fornecedores": {
      const cnpj = String(data.cnpj ?? "");
      const other = await prisma.fornecedor.findFirst({ where: { cnpj, NOT: { idOrigem } } });
      if (other) return `CNPJ já existe no cadastro: ${cnpj} (idOrigem ${other.idOrigem})`;
      return null;
    }
    default:
      return null;
  }
}
