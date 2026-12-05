import fs from "node:fs";
import path from "node:path";
import { getPrisma } from "./db.js";
import { parseNdjson } from "./canonical.js";
import { readPlan } from "./plan.js";
import type { MigrationPlan } from "./plan.js";
import { currencyStringToCents, lineTotalCents } from "./money.js";

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
  expected?: string;
  actual?: string;
}

export interface VerifyReport {
  ok: boolean;
  checks: VerifyCheck[];
  divergences: Array<{
    tableName: string;
    sourcePk: string;
    kind: string;
    detail: string;
    expected?: string;
    actual?: string;
  }>;
}

interface ManifestFile {
  source: { fileName: string; sha256: string };
  tables: Array<{ sourceTable: string; targetTable: string; ndjsonFile: string; rowCount: number; columns: string[] }>;
}

export async function verifyExtract(extractDir: string, migrationRunId?: string): Promise<VerifyReport> {
  const dir = path.resolve(extractDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as ManifestFile;
  const plan = readPlan(path.join(dir, "mapping.yml"));
  const prisma = getPrisma();
  const checks: VerifyCheck[] = [];

  const run = migrationRunId
    ? await prisma.migrationRun.findUnique({ where: { id: migrationRunId } })
    : await prisma.migrationRun.findFirst({ where: { sourceHash: manifest.source.sha256 }, orderBy: { startedAt: "desc" } });

  if (!run) {
    return { ok: false, checks: [{ name: "run", ok: false, detail: "Nenhuma execução de carga encontrada para este extrato." }], divergences: [] };
  }

  // Counts: lidas = gravadas + rejeitadas
  for (const tableMap of plan.tables) {
    const entry = manifest.tables.find((t) => t.sourceTable === tableMap.sourceTable);
    if (!entry) continue;
    const result = await prisma.tableResult.findUnique({
      where: { migrationRunId_tableName: { migrationRunId: run.id, tableName: tableMap.targetTable } },
    });
    const rowsRead = result?.rowsRead ?? 0;
    const loaded = result?.rowsLoaded ?? 0;
    const rejected = result?.rowsRejected ?? 0;
    const sourceCount = entry.rowCount;
    const ok = rowsRead === sourceCount && loaded + rejected === rowsRead;
    checks.push({
      name: `contagem:${tableMap.sourceTable}`,
      ok,
      detail: ok
        ? `${tableMap.sourceTable}: ${rowsRead} lidas = ${loaded} gravadas + ${rejected} rejeitadas (origem ${sourceCount})`
        : `${tableMap.sourceTable}: inconsistência de contagem`,
      expected: `lidas=${sourceCount}, gravadas+rejeitadas=${sourceCount}`,
      actual: `lidas=${rowsRead}, gravadas=${loaded}, rejeitadas=${rejected}`,
    });
  }

  // Sums of monetary columns
  await checkMonetarySums(dir, manifest, plan, run.id, checks);

  // Monthly totals for Vendas
  await checkMonthlyTotals(dir, manifest, plan, run.id, checks);

  // Referential integrity in destination
  await checkReferentialIntegrity(run.id, checks);

  // Sale total matches items (source divergences reported, not silent)
  const sourceDivergences = await checkSaleTotals(dir, manifest, plan, run.id, checks);

  // Post-load divergences: must be ZERO beyond origins (bug if load introduced new divergence)
  const postLoadDivergences = await checkSaleTotalsInDestination(run.id, checks, sourceDivergences);

  // Persist divergences (replace for this run for these kinds)
  await prisma.divergence.deleteMany({ where: { migrationRunId: run.id, kind: { in: ["TOTAL_VENDA_DIVERGENTE", "TOTAL_VENDA_DIVERGENTE_POS_CARGA"] } } });
  for (const d of [...sourceDivergences, ...postLoadDivergences]) {
    const exists = await prisma.divergence.findFirst({ where: { migrationRunId: run.id, kind: d.kind, sourcePk: d.sourcePk, tableName: d.tableName } });
    if (!exists) {
      await prisma.divergence.create({
        data: {
          migrationRunId: run.id,
          tableName: d.tableName,
          sourcePk: d.sourcePk,
          kind: d.kind,
          detail: d.detail,
          expected: d.expected ?? null,
          actual: d.actual ?? null,
        },
      });
    }
  }

  // Persist source divergences as alerts (qualidade de dado)
  await persistSaleDivergenceAlerts(run.id, sourceDivergences);

  // Alertas abertos
  const openAlerts = await prisma.alert.count({ where: { migrationRunId: run.id, status: "aberto" } });
  const totalAlerts = await prisma.alert.count({ where: { migrationRunId: run.id } });
  checks.push({
    name: "alertas:abertos",
    ok: true, // alertas abertos não invalidam conferência; são qualidade de dado
    detail: `Alertas de qualidade: ${totalAlerts} no total, ${openAlerts} abertos`,
    expected: "informativo",
    actual: String(openAlerts),
  });

  const ok = checks.every((c) => c.ok);
  return { ok, checks, divergences: [...sourceDivergences, ...postLoadDivergences] };
}

async function persistSaleDivergenceAlerts(
  runId: string,
  divergences: VerifyReport["divergences"],
): Promise<void> {
  const prisma = getPrisma();
  for (const d of divergences) {
    if (d.kind !== "TOTAL_VENDA_DIVERGENTE") continue;
    const existing = await prisma.alert.findFirst({
      where: { migrationRunId: runId, sourceTable: "Vendas", sourcePk: d.sourcePk, code: "TOTAL_DIVERGENTE" },
    });
    if (!existing) {
      await prisma.alert.create({
        data: {
          migrationRunId: runId,
          tableName: "vendas",
          sourceTable: "Vendas",
          rowIndex: -1,
          sourcePk: d.sourcePk,
          columnName: "Total",
          code: "TOTAL_DIVERGENTE",
          message: d.detail,
          rawValue: d.actual ?? null,
          severity: "aviso",
          rowJson: JSON.stringify({ IdVenda: d.sourcePk, esperadoCentavos: d.expected, atualCentavos: d.actual }),
          status: "aberto",
        },
      });
    }
  }
}

async function checkMonetarySums(
  dir: string,
  manifest: ManifestFile,
  plan: MigrationPlan,
  runId: string,
  checks: VerifyCheck[],
): Promise<void> {
  const prisma = getPrisma();

  // Vendas.Total
  {
    const entry = manifest.tables.find((t) => t.sourceTable === "Vendas");
    if (entry) {
      const rows = parseNdjson(fs.readFileSync(path.join(dir, entry.ndjsonFile), "utf8"));
      const sourceSum = rows.reduce((acc, r) => acc + currencyStringToCents(String(r["Total"])), 0);
      const destAgg = await prisma.venda.aggregate({ _sum: { totalCents: true }, where: { migrationRunId: runId } });
      const destSum = destAgg._sum.totalCents ?? 0;
      // destination should equal sum of accepted source rows. Compute accepted sum.
      const acceptedSourceSum = await sumAcceptedSource(manifest, dir, "Vendas", "Total", runId);
      const ok = destSum === acceptedSourceSum;
      checks.push({
        name: "soma:vendas.Total",
        ok,
        detail: ok
          ? `Vendas.Total: soma destino ${destSum} centavos confere com origem aceita ${acceptedSourceSum} (origem total ${sourceSum})`
          : `Vendas.Total: divergência de soma`,
        expected: String(acceptedSourceSum),
        actual: String(destSum),
      });
    }
  }

  // ItensVenda.PrecoUnit (sum of unit prices, as a column sum check)
  {
    const entry = manifest.tables.find((t) => t.sourceTable === "ItensVenda");
    if (entry) {
      const acceptedSourceSum = await sumAcceptedSource(manifest, dir, "ItensVenda", "PrecoUnit", runId);
      const destAgg = await prisma.itemVenda.aggregate({ _sum: { precoUnitCents: true }, where: { migrationRunId: runId } });
      const destSum = destAgg._sum.precoUnitCents ?? 0;
      const ok = destSum === acceptedSourceSum;
      checks.push({
        name: "soma:itens_venda.PrecoUnit",
        ok,
        detail: ok
          ? `ItensVenda.PrecoUnit: soma destino ${destSum} centavos confere com origem aceita ${acceptedSourceSum}`
          : `ItensVenda.PrecoUnit: divergência de soma`,
        expected: String(acceptedSourceSum),
        actual: String(destSum),
      });
    }
  }
}

async function sumAcceptedSource(
  manifest: ManifestFile,
  dir: string,
  sourceTable: string,
  column: string,
  runId: string,
): Promise<number> {
  const prisma = getPrisma();
  const entry = manifest.tables.find((t) => t.sourceTable === sourceTable);
  if (!entry) return 0;
  const rows = parseNdjson(fs.readFileSync(path.join(dir, entry.ndjsonFile), "utf8"));
  const rejections = await prisma.rejection.findMany({
    where: { migrationRunId: runId, sourceTable },
    select: { rowIndex: true },
  });
  const rejectedRows = new Set(rejections.map((r) => r.rowIndex));
  let sum = 0;
  for (let i = 0; i < rows.length; i++) {
    if (rejectedRows.has(i)) continue;
    const raw = rows[i][column];
    if (raw === null || raw === undefined) continue;
    sum += currencyStringToCents(String(raw));
  }
  return sum;
}

async function checkMonthlyTotals(
  dir: string,
  manifest: ManifestFile,
  plan: MigrationPlan,
  runId: string,
  checks: VerifyCheck[],
): Promise<void> {
  const prisma = getPrisma();
  const entry = manifest.tables.find((t) => t.sourceTable === "Vendas");
  if (!entry) return;
  const rows = parseNdjson(fs.readFileSync(path.join(dir, entry.ndjsonFile), "utf8"));
  const rejections = await prisma.rejection.findMany({ where: { migrationRunId: runId, sourceTable: "Vendas" }, select: { rowIndex: true } });
  const rejectedRows = new Set(rejections.map((r) => r.rowIndex));

  const sourceByMonth = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    if (rejectedRows.has(i)) continue;
    const row = rows[i];
    const dt = new Date(String(row["DataVenda"]));
    const month = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    sourceByMonth.set(month, (sourceByMonth.get(month) ?? 0) + currencyStringToCents(String(row["Total"])));
  }

  const destRows = await prisma.venda.findMany({ where: { migrationRunId: runId }, select: { dataVenda: true, totalCents: true } });
  const destByMonth = new Map<string, number>();
  for (const r of destRows) {
    const dt = r.dataVenda;
    const month = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    destByMonth.set(month, (destByMonth.get(month) ?? 0) + r.totalCents);
  }

  const months = Array.from(new Set([...sourceByMonth.keys(), ...destByMonth.keys()])).sort();
  const diffs: string[] = [];
  for (const m of months) {
    const s = sourceByMonth.get(m) ?? 0;
    const d = destByMonth.get(m) ?? 0;
    if (s !== d) diffs.push(`${m}: origem=${s} destino=${d}`);
  }
  checks.push({
    name: "mensal:vendas",
    ok: diffs.length === 0,
    detail: diffs.length === 0
      ? `Vendas por mês: ${months.length} meses conferem`
      : `Vendas por mês: divergências em ${diffs.join("; ")}`,
    expected: "sem diferenças",
    actual: diffs.length === 0 ? "sem diferenças" : diffs.join("; "),
  });
}

async function checkReferentialIntegrity(runId: string, checks: VerifyCheck[]): Promise<void> {
  const prisma = getPrisma();
  const problems: string[] = [];

  const produtosOrfaos = await prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT COUNT(*) as n FROM Produto p WHERE p.migrationRunId = ? AND p.idFornecedor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM Fornecedor f WHERE f.idOrigem = p.idFornecedor)`,
    runId,
  );
  const nProd = Number(produtosOrfaos[0]?.n ?? 0);
  if (nProd > 0) problems.push(`Produtos com fornecedor inexistente: ${nProd}`);

  const vendasOrfas = await prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT COUNT(*) as n FROM Venda v WHERE v.migrationRunId = ? AND v.idCliente IS NOT NULL AND NOT EXISTS (SELECT 1 FROM Cliente c WHERE c.idOrigem = v.idCliente)`,
    runId,
  );
  if (Number(vendasOrfas[0]?.n ?? 0) > 0) problems.push(`Vendas com cliente inexistente: ${Number(vendasOrfas[0]?.n ?? 0)}`);

  const itensVendaOrfa = await prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT COUNT(*) as n FROM ItemVenda i WHERE i.migrationRunId = ? AND NOT EXISTS (SELECT 1 FROM Venda v WHERE v.idOrigem = i.idVenda)`,
    runId,
  );
  if (Number(itensVendaOrfa[0]?.n ?? 0) > 0) problems.push(`Itens com venda inexistente: ${Number(itensVendaOrfa[0]?.n ?? 0)}`);

  const itensProdOrfao = await prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(
    `SELECT COUNT(*) as n FROM ItemVenda i WHERE i.migrationRunId = ? AND NOT EXISTS (SELECT 1 FROM Produto p WHERE p.idOrigem = i.idProduto)`,
    runId,
  );
  if (Number(itensProdOrfao[0]?.n ?? 0) > 0) problems.push(`Itens com produto inexistente: ${Number(itensProdOrfao[0]?.n ?? 0)}`);

  checks.push({
    name: "integridade_referencial",
    ok: problems.length === 0,
    detail: problems.length === 0 ? "Integridade referencial: sem órfãos" : `Integridade referencial: ${problems.join("; ")}`,
    expected: "0 órfãos",
    actual: problems.length === 0 ? "0 órfãos" : problems.join("; "),
  });
}

async function checkSaleTotals(
  dir: string,
  manifest: ManifestFile,
  plan: MigrationPlan,
  runId: string,
  checks: VerifyCheck[],
): Promise<VerifyReport["divergences"]> {
  const divergences: VerifyReport["divergences"] = [];
  const entry = manifest.tables.find((t) => t.sourceTable === "Vendas");
  const itensEntry = manifest.tables.find((t) => t.sourceTable === "ItensVenda");
  if (!entry || !itensEntry) return divergences;
  const vendas = parseNdjson(fs.readFileSync(path.join(dir, entry.ndjsonFile), "utf8"));
  const itens = parseNdjson(fs.readFileSync(path.join(dir, itensEntry.ndjsonFile), "utf8"));

  // group items by sale
  const itensByVenda = new Map<string, Array<Record<string, unknown>>>();
  for (const it of itens) {
    const idVenda = String(it["IdVenda"]);
    const arr = itensByVenda.get(idVenda) ?? [];
    arr.push(it);
    itensByVenda.set(idVenda, arr);
  }

  for (const v of vendas) {
    const idVenda = String(v["IdVenda"]);
    const vItens = itensByVenda.get(idVenda) ?? [];
    let soma = 0;
    for (const it of vItens) {
      soma += lineTotalCents(String(it["PrecoUnit"]), Number(it["Quantidade"]));
    }
    const total = currencyStringToCents(String(v["Total"]));
    if (soma !== total) {
      divergences.push({
        tableName: "vendas",
        sourcePk: idVenda,
        kind: "TOTAL_VENDA_DIVERGENTE",
        detail: `Venda ${idVenda}: total declarado ${String(v["Total"])} (${total} centavos) difere da soma dos itens (${soma} centavos)`,
        expected: String(soma),
        actual: String(total),
      });
    }
  }

  checks.push({
    name: "vendas:total_confere_itens_origem",
    ok: true, // divergência de origem é qualidade de dado (alerta), não falha de carga
    detail:
      divergences.length === 0
        ? "Totais das vendas conferem com a soma dos itens (origem)"
        : `${divergences.length} venda(s) com total divergente da soma dos itens na origem (carregadas com alerta, não corrigidas em silêncio)`,
    expected: "0 divergências novas",
    actual: `${divergences.length} divergência(s) de origem (alertas)`,
  });
  return divergences;
}

async function checkSaleTotalsInDestination(
  runId: string,
  checks: VerifyCheck[],
  sourceDivergences: VerifyReport["divergences"],
): Promise<VerifyReport["divergences"]> {
  const prisma = getPrisma();
  const vendas = await prisma.venda.findMany({ where: { migrationRunId: runId }, select: { idOrigem: true, totalCents: true } });
  const itens = await prisma.itemVenda.findMany({ where: { migrationRunId: runId }, select: { idVenda: true, quantidade: true, precoUnitCents: true } });
  const byVenda = new Map<number, number>();
  for (const it of itens) {
    const line = lineTotalCentsFromStored(it.precoUnitCents, it.quantidade);
    byVenda.set(it.idVenda, (byVenda.get(it.idVenda) ?? 0) + line);
  }
  const sourcePks = new Set(sourceDivergences.map((d) => d.sourcePk));
  // Vendas que têm itens rejeitados: a diferença pós-carga é consequência esperada da rejeição, não bug.
  const rejectedItemSales = await prisma.$queryRawUnsafe<Array<{ idVenda: bigint | number }>>(
    `SELECT DISTINCT CAST(json_extract(rowJson, '$.IdVenda') AS INTEGER) as idVenda
     FROM Rejection WHERE migrationRunId = ? AND sourceTable = 'ItensVenda'`,
    runId,
  );
  const rejectedItemSalePks = new Set(rejectedItemSales.map((r) => String(Number(r.idVenda))));

  const postLoadDivergences: VerifyReport["divergences"] = [];
  const postLoadExplained: VerifyReport["divergences"] = [];
  for (const v of vendas) {
    const soma = byVenda.get(v.idOrigem) ?? 0;
    if (soma !== v.totalCents) {
      // Se é uma divergência já existente na origem, não é bug de carga.
      if (sourcePks.has(String(v.idOrigem))) continue;
      const entry = {
        tableName: "vendas",
        sourcePk: String(v.idOrigem),
        kind: "TOTAL_VENDA_DIVERGENTE_POS_CARGA",
        detail: `Venda ${v.idOrigem} (pós-carga): total carregado ${v.totalCents} centavos difere da soma dos itens carregados ${soma} centavos (divergência introduzida pela carga)`,
        expected: String(soma),
        actual: String(v.totalCents),
      };
      if (rejectedItemSalePks.has(String(v.idOrigem))) {
        postLoadExplained.push({ ...entry, detail: entry.detail.replace("(divergência introduzida pela carga)", "(consequência esperada de item rejeitado por FK irrecuperável)") });
      } else {
        postLoadDivergences.push(entry);
      }
    }
  }
  checks.push({
    name: "vendas:total_confere_itens_destino",
    ok: postLoadDivergences.length === 0,
    detail: postLoadDivergences.length === 0
      ? (postLoadExplained.length === 0
        ? "Totais das vendas pós-carga conferem com a soma dos itens carregados (sem divergência nova)"
        : `Totais pós-carga conferem, exceto ${postLoadExplained.length} venda(s) com diferença explicada por rejeição de item irrecuperável`)
      : `${postLoadDivergences.length} venda(s) com divergência introduzida pela carga (bug)`,
    expected: "0 divergências novas pós-carga",
    actual: String(postLoadDivergences.length),
  });
  // Retorna também as explicadas para transparência (não contam como bug)
  return [...postLoadDivergences, ...postLoadExplained];
  return postLoadDivergences;
}

function lineTotalCentsFromStored(precoUnitCents: number, quantidade: number): number {
  const qStr = String(quantidade);
  const [qi, qf = ""] = qStr.split(".");
  const qScale = BigInt(qf.length);
  const qScaled = BigInt(qi + qf);
  const denom = 10n ** qScale;
  const raw = BigInt(precoUnitCents) * qScaled;
  const half = denom / 2n;
  const cents = (raw >= 0n ? (raw + half) / denom : (raw - half) / denom);
  return Number(cents);
}
