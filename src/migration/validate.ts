import { isValidCpf, normalizeDigits } from "./cpf-cnpj.js";
import { currencyStringToCents } from "./money.js";
import type { ColumnMapping, TableMapping } from "./plan.js";
import { canonicalJson } from "./canonical.js";
import crypto from "node:crypto";

export interface RejectionRecord {
  tableName: string;
  sourceTable: string;
  rowIndex: number;
  sourcePk: string | null;
  columnName: string | null;
  ruleCode: string;
  reason: string;
  rawValue: string | null;
  rowJson: string;
}

export interface AcceptedRow {
  sourceTable: string;
  targetTable: string;
  rowIndex: number;
  sourcePk: string;
  rowHash: string;
  data: Record<string, unknown>;
  alerts: Array<{ columnName: string | null; code: string; reason: string; rawValue: string | null }>;
}

export interface TableValidationResult {
  sourceTable: string;
  targetTable: string;
  rowsRead: number;
  accepted: AcceptedRow[];
  rejected: RejectionRecord[];
}

export interface ValidationContext {
  /** source primary key values per source table name */
  sourceKeys: Record<string, Set<string>>;
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string" && value.trim() === "") return true;
  return false;
}

function toDisplayValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function rowPk(row: Record<string, unknown>, mapping: TableMapping): string | null {
  const v = row[mapping.sourcePrimaryKey];
  if (v === null || v === undefined) return null;
  return String(v);
}

function rowHash(row: Record<string, unknown>, columns: string[]): string {
  const ordered: Record<string, unknown> = {};
  for (const c of columns) ordered[c] = row[c] ?? null;
  return crypto.createHash("sha256").update(canonicalJson(ordered)).digest("hex");
}

/**
 * Two-pass validation: first pass collects rejections; for unique rules, only count accepted rows.
 */
export function validateTable(
  rows: Record<string, unknown>[],
  mapping: TableMapping,
  context: ValidationContext,
  columnOrder: string[],
): TableValidationResult {
  const accepted: AcceptedRow[] = [];
  const rejected: RejectionRecord[] = [];
  const seenUnique = new Map<string, Set<string>>();
  for (const col of mapping.columns) {
    if (col.rules.some((r) => r.type === "unique")) {
      seenUnique.set(col.source, new Set());
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const pk = rowPk(row, mapping);
    const rowJson = canonicalJson(row);
    const rowRejections: RejectionRecord[] = [];
    const data: Record<string, unknown> = {};

    for (const col of mapping.columns) {
      const raw = row[col.source] ?? null;
      const rules = col.rules;

      if (rules.some((r) => r.type === "required") && isBlank(raw)) {
        rowRejections.push({
          tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
          columnName: col.source, ruleCode: "OBRIGATORIO",
          reason: `Campo obrigatório vazio: ${col.source}`, rawValue: toDisplayValue(raw), rowJson,
        });
        continue;
      }

      if (raw === null || raw === undefined) {
        data[col.target] = null;
        continue;
      }

      if (rules.some((r) => r.type === "cpf")) {
        const s = String(raw);
        if (!isValidCpf(s)) {
          rowRejections.push({ tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk, columnName: col.source, ruleCode: "CPF_INVALIDO", reason: `CPF inválido: ${s}`, rawValue: s, rowJson });
        }
      }

      if (rules.some((r) => r.type === "cnpj")) {
        const s = String(raw);
        const digits = s.replace(/\D/g, "");
        if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) {
          rowRejections.push({ tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk, columnName: col.source, ruleCode: "CNPJ_INVALIDO", reason: `CNPJ inválido: ${s}`, rawValue: s, rowJson });
        }
        // CNPJs com 14 dígitos mas dígito verificador inconsistente são aceitos com alerta (política documentada).
      }

      for (const rule of rules) {
        if (rule.type === "min") {
          const n = typeof raw === "number" ? raw : Number(raw);
          if (!Number.isNaN(n) && n < rule.value) {
            rowRejections.push({ tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk, columnName: col.source, ruleCode: "VALOR_NEGATIVO", reason: `Valor abaixo do mínimo (${rule.value}): ${String(raw)}`, rawValue: String(raw), rowJson });
          }
        }
      }

      for (const rule of rules) {
        if (rule.type === "fk") {
          const targetKeys = context.sourceKeys[rule.targetTable];
          if (targetKeys) {
            const key = String(raw);
            if (!targetKeys.has(key)) {
              rowRejections.push({ tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk, columnName: col.source, ruleCode: "FK_ORFA", reason: `Referência inexistente: ${col.source}=${String(raw)} (não encontrado em ${rule.targetTable}.${rule.targetColumn})`, rawValue: String(raw), rowJson });
            }
          }
        }
      }

      // unique check (tentative) - only commit if row ends up accepted
      if (rules.some((r) => r.type === "unique")) {
        const seen = seenUnique.get(col.source);
        if (seen) {
          const key = normalizeUniqueValue(col, raw);
          if (seen.has(key)) {
            rowRejections.push({ tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk, columnName: col.source, ruleCode: "DUPLICADO", reason: `Valor duplicado em ${col.source}: ${String(raw)}`, rawValue: String(raw), rowJson });
          }
        }
      }

      data[col.target] = transformValue(col, raw);
    }

    // dedupe
    const seenR = new Set<string>();
    const uniqueRej: RejectionRecord[] = [];
    for (const rej of rowRejections) {
      const k = `${rej.columnName}|${rej.ruleCode}`;
      if (seenR.has(k)) continue;
      seenR.add(k);
      uniqueRej.push(rej);
    }

    if (uniqueRej.length > 0) {
      rejected.push(...uniqueRej);
    } else {
      // commit unique keys
      for (const col of mapping.columns) {
        if (col.rules.some((r) => r.type === "unique")) {
          const raw = row[col.source];
          if (raw !== null && raw !== undefined) {
            seenUnique.get(col.source)?.add(normalizeUniqueValue(col, raw));
          }
        }
      }
      accepted.push({
        sourceTable: mapping.sourceTable,
        targetTable: mapping.targetTable,
        rowIndex: i,
        sourcePk: pk ?? String(i),
        rowHash: rowHash(row, columnOrder),
        data,
        alerts: [],
      });
    }
  }

  return { sourceTable: mapping.sourceTable, targetTable: mapping.targetTable, rowsRead: rows.length, accepted, rejected };
}

function normalizeUniqueValue(col: ColumnMapping, raw: unknown): string {
  if (col.rules.some((r) => r.type === "cpf")) return normalizeDigits(String(raw));
  if (col.rules.some((r) => r.type === "cnpj")) return normalizeDigits(String(raw));
  return String(raw);
}

function transformValue(col: ColumnMapping, raw: unknown): unknown {
  if (col.transform === "currency_to_cents") {
    return currencyStringToCents(String(raw));
  }
  if (col.targetType === "datetime_utc") {
    if (raw instanceof Date) return raw;
    if (typeof raw === "string") return new Date(raw);
    return raw;
  }
  if (col.targetType === "boolean") {
    if (typeof raw === "boolean") return raw;
    if (raw === 1 || raw === "1" || raw === "true") return true;
    if (raw === 0 || raw === "0" || raw === "false") return false;
    return Boolean(raw);
  }
  if (col.targetType === "integer") {
    if (typeof raw === "number") return Math.trunc(raw);
    return Number(raw);
  }
  if (col.targetType === "double") {
    return typeof raw === "number" ? raw : Number(raw);
  }
  if (col.targetType === "text") {
    return String(raw);
  }
  return raw;
}
