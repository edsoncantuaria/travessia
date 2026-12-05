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
  rejectionId?: number;
  alertId?: number;
  status: "corrigida" | "rejeitada";
  message: string;
  correctionId?: number;
}

export interface AlertCorrectionInput {
  alertId: number;
  fieldName: string;
  newValue: string;
  reason: string;
  actor: string;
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

async function loadPlanForRun(run: { mappingJson: string | null }, extractDir?: string): Promise<MigrationPlan | null> {
  if (run.mappingJson) return JSON.parse(run.mappingJson) as MigrationPlan;
  if (extractDir) return readPlan(path.join(path.resolve(extractDir), "mapping.yml"));
  return null;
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
  return { sourceKeys };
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

  const run = await prisma.migrationRun.findUnique({ where: { id: rejection.migrationRunId } });
  const plan = run ? await loadPlanForRun(run, extractDir) : null;
  if (!plan) return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: "Plano de mapeamento não encontrado para a execução." };

  const tableMap = plan.tables.find((t) => t.sourceTable === rejection.sourceTable);
  if (!tableMap) return { ok: false, rejectionId: input.rejectionId, status: "rejeitada", message: `Tabela ${rejection.sourceTable} não encontrada no plano.` };

  const context = await buildContextFromDb(plan);
  const columnOrder = Object.keys(row);
  const result = validateTable([correctedRow], tableMap, context, columnOrder);

  const blockingAlert = result.alerts.find((a) => a.columnName === input.fieldName);
  if (result.rejected.length > 0 || blockingAlert) {
    const reason = result.rejected[0]?.reason ?? blockingAlert?.message ?? "Valor inválido.";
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
        resultDetail: reason,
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
        detail: `Correção rejeitada: ${reason}. Motivo: ${input.reason}`,
      },
    });
    return { ok: false, rejectionId: rejection.id, status: "rejeitada", message: `Correção rejeitada: ${reason}`, correctionId: correction.id };
  }

  const accepted = result.accepted[0];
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

  await prisma.rejection.update({ where: { id: rejection.id }, data: { status: "corrigida" } });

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

export async function applyAlertCorrection(input: AlertCorrectionInput, extractDir?: string): Promise<CorrectionResult> {
  const prisma = getPrisma();
  const alert = await prisma.alert.findUnique({ where: { id: input.alertId } });
  if (!alert) return { ok: false, alertId: input.alertId, status: "rejeitada", message: "Alerta não encontrado." };
  if (alert.status === "resolvido") {
    return { ok: false, alertId: input.alertId, status: "rejeitada", message: "Alerta já foi resolvido." };
  }

  const row = JSON.parse(alert.rowJson) as Record<string, unknown>;
  const oldValue = row[input.fieldName] ?? null;
  const newValue = parseMaybeNumber(input.newValue);
  const correctedRow = { ...row, [input.fieldName]: newValue };

  const run = await prisma.migrationRun.findUnique({ where: { id: alert.migrationRunId } });
  const plan = run ? await loadPlanForRun(run, extractDir) : null;
  if (!plan) return { ok: false, alertId: input.alertId, status: "rejeitada", message: "Plano de mapeamento não encontrado para a execução." };

  const tableMap = plan.tables.find((t) => t.sourceTable === alert.sourceTable);
  if (!tableMap) return { ok: false, alertId: input.alertId, status: "rejeitada", message: `Tabela ${alert.sourceTable} não encontrada no plano.` };

  const context = await buildContextFromDb(plan);
  const columnOrder = Object.keys(row);
  const result = validateTable([correctedRow], tableMap, context, columnOrder);

  const blockingAlert = result.alerts.find((a) => a.columnName === input.fieldName);
  if (result.rejected.length > 0 || blockingAlert) {
    const reason = result.rejected[0]?.reason ?? blockingAlert?.message ?? "Valor inválido.";
    const correction = await prisma.alertCorrection.create({
      data: {
        alertId: alert.id,
        migrationRunId: alert.migrationRunId,
        fieldName: input.fieldName,
        oldValue: oldValue === null ? null : String(oldValue),
        newValue: input.newValue,
        reason: input.reason,
        actor: input.actor,
        result: "rejeitada",
        resultDetail: reason,
      },
    });
    await prisma.auditEvent.create({
      data: {
        migrationRunId: alert.migrationRunId,
        actor: input.actor,
        action: "CORRECAO_ALERTA_REJEITADA",
        entityType: "alert",
        entityId: String(alert.id),
        beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
        afterJson: JSON.stringify({ [input.fieldName]: newValue }),
        detail: `Correção de alerta rejeitada: ${reason}. Motivo: ${input.reason}`,
      },
    });
    return { ok: false, alertId: alert.id, status: "rejeitada", message: `Correção rejeitada: ${reason}`, correctionId: correction.id };
  }

  const accepted = result.accepted[0];
  if (!accepted) {
    return { ok: false, alertId: alert.id, status: "rejeitada", message: "Correção rejeitada: linha inválida." };
  }

  const uniqueConflict = await findUniqueConflict(tableMap.sourceTable, accepted.data, alert.sourcePk);
  if (uniqueConflict) {
    const correction = await prisma.alertCorrection.create({
      data: {
        alertId: alert.id,
        migrationRunId: alert.migrationRunId,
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
        migrationRunId: alert.migrationRunId,
        actor: input.actor,
        action: "CORRECAO_ALERTA_REJEITADA",
        entityType: "alert",
        entityId: String(alert.id),
        beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
        afterJson: JSON.stringify({ [input.fieldName]: newValue }),
        detail: `Correção de alerta rejeitada: ${uniqueConflict}. Motivo: ${input.reason}`,
      },
    });
    return { ok: false, alertId: alert.id, status: "rejeitada", message: `Correção rejeitada: ${uniqueConflict}`, correctionId: correction.id };
  }

  await upsertCorrectedRow(alert.migrationRunId, tableMap.sourceTable, accepted.data, accepted.rowHash);

  const correction = await prisma.alertCorrection.create({
    data: {
      alertId: alert.id,
      migrationRunId: alert.migrationRunId,
      fieldName: input.fieldName,
      oldValue: oldValue === null ? null : String(oldValue),
      newValue: input.newValue,
      reason: input.reason,
      actor: input.actor,
      result: "aplicada",
      resultDetail: "Alerta resolvido e linha atualizada.",
    },
  });

  await prisma.alert.update({ where: { id: alert.id }, data: { status: "resolvido" } });

  // Recalcula alerta aberto/total não é necessário aqui; contagens derivam do banco.

  await prisma.auditEvent.create({
    data: {
      migrationRunId: alert.migrationRunId,
      actor: input.actor,
      action: "CORRECAO_ALERTA_APLICADA",
      entityType: "alert",
      entityId: String(alert.id),
      beforeJson: JSON.stringify({ [input.fieldName]: oldValue }),
      afterJson: JSON.stringify({ [input.fieldName]: newValue }),
      detail: `Correção de alerta aplicada em ${alert.sourceTable}.${input.fieldName}. Motivo: ${input.reason}`,
    },
  });

  return { ok: true, alertId: alert.id, status: "corrigida", message: "Correção aplicada e alerta resolvido.", correctionId: correction.id };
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
      if (other) return `CNPJ já existe no cadastro: ${cnpj} (idorigem ${other.idOrigem})`;
      return null;
    }
    default:
      return null;
  }
}
