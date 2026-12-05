import { Injectable } from "@nestjs/common";
import fs from "node:fs";
import path from "node:path";
import { getPrisma } from "./db.js";
import { extractAccess } from "./extract.js";
import { loadExtract } from "./load.js";
import { verifyExtract } from "./verify.js";
import { applyCorrection, applyAlertCorrection } from "./correct.js";
import { inspectAccess } from "./access-reader.js";

@Injectable()
export class MigrationService {
  private prisma() {
    return getPrisma();
  }

  async listRuns() {
    const runs = await this.prisma().migrationRun.findMany({
      orderBy: { startedAt: "desc" },
      include: { tableResults: { orderBy: { tableName: "asc" } }, _count: { select: { rejections: true, alerts: true, auditEvents: true, divergences: true } } },
    });
    return Promise.all(runs.map((r) => this.withOpenAlertCounts(r)));
  }

  /** O painel mostra os alertas ABERTOS por tabela (inclui os da conferência, que nascem depois da carga). */
  private async withOpenAlertCounts<T extends { id: string; tableResults: Array<{ tableName: string; rowsAlerted: number }> }>(run: T): Promise<T> {
    const groups = await this.prisma().alert.groupBy({ by: ["tableName"], where: { migrationRunId: run.id, status: "aberto" }, _count: { _all: true } });
    const open = new Map(groups.map((g) => [g.tableName, g._count._all]));
    return { ...run, tableResults: run.tableResults.map((t) => ({ ...t, rowsAlerted: open.get(t.tableName) ?? 0 })) };
  }

  async getRun(id: string) {
    const run = await this.prisma().migrationRun.findUnique({
      where: { id },
      include: { tableResults: { orderBy: { tableName: "asc" } }, divergences: { orderBy: { id: "asc" } }, _count: { select: { rejections: true, alerts: true, auditEvents: true, divergences: true } } },
    });
    return run ? this.withOpenAlertCounts(run) : null;
  }

  async createMigration(sourcePath: string, actor: string) {
    const abs = path.resolve(sourcePath);
    if (!fs.existsSync(abs)) {
      throw new Error(`Arquivo não encontrado: ${abs}`);
    }
    const outDir = path.resolve("data/extracts", path.basename(abs, path.extname(abs)));
    fs.mkdirSync(outDir, { recursive: true });
    extractAccess({ filePath: abs, outDir });
    const summary = await loadExtract({ extractDir: outDir, actor });
    const report = await verifyExtract(outDir, summary.migrationRunId);
    return { summary, report, extractDir: outDir };
  }

  async getTables(runId: string) {
    const run = await this.getRun(runId);
    if (!run) return null;
    return run.tableResults;
  }

  async getTableRows(runId: string, tableName: string, page: number, pageSize: number, q?: string) {
    const p = this.prisma();
    const skip = (page - 1) * pageSize;
    const take = pageSize;
    const contains = q?.trim() ? q.trim() : undefined;

    switch (tableName) {
      case "fornecedores": {
        const where = { migrationRunId: runId, ...(contains ? { OR: [{ nome: { contains } }, { cnpj: { contains } }, { cidade: { contains } }] } : {}) };
        const [total, rows] = await Promise.all([p.fornecedor.count({ where }), p.fornecedor.findMany({ where, skip, take, orderBy: { idOrigem: "asc" } })]);
        return { total, rows };
      }
      case "produtos": {
        const where = { migrationRunId: runId, ...(contains ? { OR: [{ codigo: { contains } }, { descricao: { contains } }] } : {}) };
        const [total, rows] = await Promise.all([p.produto.count({ where }), p.produto.findMany({ where, skip, take, orderBy: { idOrigem: "asc" } })]);
        return { total, rows };
      }
      case "clientes": {
        const where = { migrationRunId: runId, ...(contains ? { OR: [{ nome: { contains } }, { cpf: { contains } }, { bairro: { contains } }] } : {}) };
        const [total, rows] = await Promise.all([p.cliente.count({ where }), p.cliente.findMany({ where, skip, take, orderBy: { idOrigem: "asc" } })]);
        return { total, rows };
      }
      case "vendas": {
        const where = { migrationRunId: runId, ...(contains ? { OR: [{ formaPagamento: { contains } }] } : {}) };
        const [total, rows] = await Promise.all([p.venda.count({ where }), p.venda.findMany({ where, skip, take, orderBy: { idOrigem: "asc" } })]);
        return { total, rows };
      }
      case "itens_venda": {
        const where = { migrationRunId: runId };
        const [total, rows] = await Promise.all([p.itemVenda.count({ where }), p.itemVenda.findMany({ where, skip, take, orderBy: { idOrigem: "asc" } })]);
        return { total, rows };
      }
      default:
        return { total: 0, rows: [] };
    }
  }

  async getRejections(runId: string, filters: { tableName?: string; status?: string; ruleCode?: string; q?: string; page: number; pageSize: number }) {
    const where = {
      migrationRunId: runId,
      ...(filters.tableName ? { sourceTable: filters.tableName } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.ruleCode ? { ruleCode: filters.ruleCode } : {}),
      ...(filters.q ? { OR: [{ reason: { contains: filters.q } }, { rawValue: { contains: filters.q } }, { sourcePk: { contains: filters.q } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma().rejection.count({ where }),
      this.prisma().rejection.findMany({ where, orderBy: [{ sourceTable: "asc" }, { rowIndex: "asc" }], skip: (filters.page - 1) * filters.pageSize, take: filters.pageSize, include: { corrections: { orderBy: { createdAt: "asc" } } } }),
    ]);
    return { total, rows };
  }

  async getRejection(id: number) {
    return this.prisma().rejection.findUnique({ where: { id }, include: { corrections: { orderBy: { createdAt: "asc" } }, migrationRun: true } });
  }

  async correctRejection(input: { rejectionId: number; fieldName: string; newValue: string; reason: string; actor: string }) {
    return applyCorrection(input);
  }

  async getAlerts(runId: string, filters: { tableName?: string; status?: string; code?: string; q?: string; page: number; pageSize: number }) {
    const where = {
      migrationRunId: runId,
      ...(filters.tableName ? { sourceTable: filters.tableName } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.code ? { code: filters.code } : {}),
      ...(filters.q ? { OR: [{ message: { contains: filters.q } }, { rawValue: { contains: filters.q } }, { sourcePk: { contains: filters.q } }] } : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma().alert.count({ where }),
      this.prisma().alert.findMany({ where, orderBy: [{ sourceTable: "asc" }, { rowIndex: "asc" }], skip: (filters.page - 1) * filters.pageSize, take: filters.pageSize, include: { corrections: { orderBy: { createdAt: "asc" } } } }),
    ]);
    return { total, rows };
  }

  async getAlert(id: number) {
    return this.prisma().alert.findUnique({ where: { id }, include: { corrections: { orderBy: { createdAt: "asc" } }, migrationRun: true } });
  }

  async correctAlert(input: { alertId: number; fieldName: string; newValue: string; reason: string; actor: string }) {
    return applyAlertCorrection(input);
  }

  async listAudit(runId: string, page: number, pageSize: number) {
    const where = { migrationRunId: runId };
    const [total, rows] = await Promise.all([
      this.prisma().auditEvent.count({ where }),
      this.prisma().auditEvent.findMany({ where, orderBy: { createdAt: "asc" }, skip: (page - 1) * pageSize, take: pageSize }),
    ]);
    return { total, rows };
  }

  async getVerifyReport(runId: string) {
    const run = await this.prisma().migrationRun.findUnique({
      where: { id: runId },
      include: { tableResults: true, divergences: true, _count: { select: { alerts: true, rejections: true } } },
    });
    if (!run) return null;
    const openAlerts = await this.prisma().alert.count({ where: { migrationRunId: runId, status: "aberto" } });
    // Relatório leve baseado no estado gravado (sem recomputar verify completo).
    const checks = run.tableResults.map((tr) => ({
      name: `contagem:${tr.sourceTable}`,
      ok: tr.rowsRead === tr.rowsLoaded + tr.rowsRejected,
      detail: `lidas=${tr.rowsRead} gravadas=${tr.rowsLoaded} rejeitadas=${tr.rowsRejected} alertas=${tr.rowsAlerted}`,
    }));
    const refDivs = run.divergences.filter((d) => d.kind === "FK_ORFA_DESTINO");
    checks.push({
      name: "integridade_referencial",
      ok: refDivs.length === 0,
      detail: refDivs.length === 0 ? "Sem órfãos" : `${refDivs.length} órfãos no destino`,
    });
    const postLoad = run.divergences.filter((d) => d.kind === "TOTAL_VENDA_DIVERGENTE_POS_CARGA");
    checks.push({
      name: "pos_carga_sem_divergencia_nova",
      ok: postLoad.length === 0,
      detail: postLoad.length === 0 ? "Sem divergência nova pós-carga" : `${postLoad.length} divergência(s) nova(s) pós-carga`,
    });
    checks.push({
      name: "alertas:abertos",
      ok: true,
      detail: `Alertas de qualidade: ${run._count.alerts} no total, ${openAlerts} abertos`,
    });
    const sourceDivs = run.divergences.filter((d) => d.kind === "TOTAL_VENDA_DIVERGENTE");
    return { ok: checks.every((c) => c.ok), checks, divergences: run.divergences, openAlerts, totalAlerts: run._count.alerts, sourceDivergences: sourceDivs.length, postLoadDivergences: postLoad.length };
  }

  async getMonthlyTotals(runId: string) {
    const rows = await this.prisma().venda.findMany({ where: { migrationRunId: runId }, select: { dataVenda: true, totalCents: true } });
    const byMonth = new Map<string, number>();
    for (const r of rows) {
      const d = r.dataVenda;
      const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      byMonth.set(month, (byMonth.get(month) ?? 0) + r.totalCents);
    }
    return Array.from(byMonth.entries()).sort(([a],[b]) => a.localeCompare(b)).map(([month, totalCents]) => ({ month, totalCents }));
  }

  inspectSource(sourcePath: string) {
    return inspectAccess(path.resolve(sourcePath));
  }
}
