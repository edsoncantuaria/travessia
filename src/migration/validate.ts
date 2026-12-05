import { isValidCpf, normalizeDigits } from "./cpf-cnpj.js";
import { currencyStringToCents } from "./money.js";
import type { ColumnMapping, TableMapping, ColumnRule } from "./plan.js";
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

export interface AlertRecord {
  tableName: string;
  sourceTable: string;
  rowIndex: number;
  sourcePk: string | null;
  columnName: string | null;
  code: string;
  message: string;
  rawValue: string | null;
  severity: "aviso" | "info";
  rowJson: string;
}

export interface AcceptedRow {
  sourceTable: string;
  targetTable: string;
  rowIndex: number;
  sourcePk: string;
  rowHash: string;
  data: Record<string, unknown>;
  alerts: AlertRecord[];
}

export interface TableValidationResult {
  sourceTable: string;
  targetTable: string;
  rowsRead: number;
  accepted: AcceptedRow[];
  rejected: RejectionRecord[];
  alerts: AlertRecord[];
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

function hasRule(col: ColumnMapping, type: ColumnRule["type"]): boolean {
  return col.rules.some((r) => r.type === type);
}

function isSourcePkColumn(col: ColumnMapping, mapping: TableMapping): boolean {
  return col.source === mapping.sourcePrimaryKey;
}

/**
 * Política de migração:
 * - REJEITA apenas o irrepresentável: PK ausente/duplicada, tipo impossível, FK obrigatória
 *   apontando para registro inexistente na origem.
 * - CARREGA com ALERTA o que é qualidade de dado: obrigatório não-PK, CPF/CNPJ inválido,
 *   duplicado não-PK, valor fora de faixa, FK opcional inexistente na origem (nulificada),
 *   data nula em campo opcional.
 */
export function validateTable(
  rows: Record<string, unknown>[],
  mapping: TableMapping,
  context: ValidationContext,
  columnOrder: string[],
): TableValidationResult {
  const accepted: AcceptedRow[] = [];
  const rejected: RejectionRecord[] = [];
  const alerts: AlertRecord[] = [];

  // rastreia PKs vistos para rejeitar duplicada/ausente
  const seenPks = new Set<string>();
  // rastreia unicidade não-PK (gera alerta, não rejeita)
  const seenUnique = new Map<string, Set<string>>();
  for (const col of mapping.columns) {
    if (hasRule(col, "unique") && !isSourcePkColumn(col, mapping)) {
      seenUnique.set(col.source, new Set());
    }
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const pk = rowPk(row, mapping);
    const rowJson = canonicalJson(row);
    const rowRejections: RejectionRecord[] = [];
    const rowAlerts: AlertRecord[] = [];
    const data: Record<string, unknown> = {};

    // PK ausente/duplicada -> rejeição (irrepresentável)
    if (pk === null || pk === "") {
      rejected.push({
        tableName: mapping.targetTable,
        sourceTable: mapping.sourceTable,
        rowIndex: i,
        sourcePk: pk,
        columnName: mapping.sourcePrimaryKey,
        ruleCode: "PK_AUSENTE",
        reason: `Chave primária ausente em ${mapping.sourcePrimaryKey}`,
        rawValue: toDisplayValue(row[mapping.sourcePrimaryKey]),
        rowJson,
      });
      continue;
    }
    if (seenPks.has(pk)) {
      rejected.push({
        tableName: mapping.targetTable,
        sourceTable: mapping.sourceTable,
        rowIndex: i,
        sourcePk: pk,
        columnName: mapping.sourcePrimaryKey,
        ruleCode: "PK_DUPLICADA",
        reason: `Chave primária duplicada em ${mapping.sourcePrimaryKey}: ${pk}`,
        rawValue: pk,
        rowJson,
      });
      continue;
    }

    let impossibleType = false;

    for (const col of mapping.columns) {
      const raw = row[col.source] ?? null;
      const rules = col.rules;
      const required = hasRule(col, "required");
      const isPk = isSourcePkColumn(col, mapping);

      if (required && isBlank(raw)) {
        if (isPk) {
          rowRejections.push({
            tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
            columnName: col.source, ruleCode: "PK_AUSENTE",
            reason: `Chave primária ausente: ${col.source}`, rawValue: toDisplayValue(raw), rowJson,
          });
        } else {
          // qualidade de dado: carrega com alerta, mantém valor original (string vazia/null)
          rowAlerts.push({
            tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
            columnName: col.source, code: "OBRIGATORIO_VAZIO",
            message: `Campo obrigatório vazio: ${col.source}. O valor foi carregado para correção.`,
            rawValue: toDisplayValue(raw), severity: "aviso", rowJson,
          });
          data[col.target] = col.targetType === "text" ? "" : (raw as unknown);
          continue;
        }
        continue;
      }

      if (raw === null || raw === undefined) {
        // data nula em campo opcional: carrega com alerta informativo quando for caso conhecido? 
        // A política lista "data nula" (produto.dataCadastro) como qualidade de dado carregada com alerta.
        if (!required && col.sourceType === "datetime") {
          rowAlerts.push({
            tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
            columnName: col.source, code: "DATA_NULA",
            message: `Data nula em ${col.source}. O registro foi carregado sem data para correção.`,
            rawValue: null, severity: "info", rowJson,
          });
        }
        data[col.target] = null;
        continue;
      }

      // tipo impossível (ex.: número não parseável em campo numérico obrigatório)
      if ((col.targetType === "integer" || col.targetType === "double" || col.targetType === "integer_cents") && !isBlank(raw)) {
        if (col.transform === "currency_to_cents") {
          const s = String(raw).trim();
          if (s !== "" && !/^-?\d+(\.\d+)?$/.test(s)) {
            rowRejections.push({
              tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
              columnName: col.source, ruleCode: "TIPO_IMPOSSIVEL",
              reason: `Valor não numérico em ${col.source}: ${s}`, rawValue: s, rowJson,
            });
            impossibleType = true;
            continue;
          }
        } else if (col.targetType === "integer" || col.targetType === "double") {
          const n = typeof raw === "number" ? raw : Number(String(raw));
          if (Number.isNaN(n)) {
            rowRejections.push({
              tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
              columnName: col.source, ruleCode: "TIPO_IMPOSSIVEL",
              reason: `Valor não numérico em ${col.source}: ${String(raw)}`, rawValue: String(raw), rowJson,
            });
            impossibleType = true;
            continue;
          }
        }
      }

      if (hasRule(col, "cpf")) {
        const s = String(raw);
        if (!isValidCpf(s)) {
          rowAlerts.push({
            tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
            columnName: col.source, code: "CPF_INVALIDO",
            message: `CPF inválido: ${s}. O registro foi carregado para correção.`,
            rawValue: s, severity: "aviso", rowJson,
          });
        }
      }

      if (hasRule(col, "cnpj")) {
        const s = String(raw);
        const digits = s.replace(/\D/g, "");
        if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) {
          rowAlerts.push({
            tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
            columnName: col.source, code: "CNPJ_INVALIDO",
            message: `CNPJ inválido: ${s}. O registro foi carregado para correção.`,
            rawValue: s, severity: "aviso", rowJson,
          });
        }
      }

      for (const rule of rules) {
        if (rule.type === "min") {
          const n = typeof raw === "number" ? raw : Number(raw);
          if (!Number.isNaN(n) && n < rule.value) {
            rowAlerts.push({
              tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
              columnName: col.source, code: "VALOR_NEGATIVO",
              message: `Valor abaixo do mínimo (${rule.value}): ${String(raw)}. O registro foi carregado para correção.`,
              rawValue: String(raw), severity: "aviso", rowJson,
            });
          }
        }
      }

      // FK
      for (const rule of rules) {
        if (rule.type === "fk") {
          const targetKeys = context.sourceKeys[rule.targetTable];
          if (targetKeys) {
            const key = String(raw);
            if (!targetKeys.has(key)) {
              // existe na origem? não - targetKeys foi construído a partir da origem
              // Se a coluna for nulável, carrega com alerta e nulifica a FK.
              // Se for obrigatória/não nulável, rejeita (irrepresentável).
              const colNullable = col.nullable;
              if (colNullable) {
                rowAlerts.push({
                  tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
                  columnName: col.source, code: "FK_ORFA_ORIGEM",
                  message: `Referência inexistente na origem: ${col.source}=${String(raw)} (não encontrado em ${rule.targetTable}.${rule.targetColumn}). Carregado sem referência para correção.`,
                  rawValue: String(raw), severity: "aviso", rowJson,
                });
                data[col.target] = null;
                continue;
              } else {
                rowRejections.push({
                  tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
                  columnName: col.source, ruleCode: "FK_ORFA_ORIGEM",
                  reason: `Referência inexistente na origem: ${col.source}=${String(raw)} (não encontrado em ${rule.targetTable}.${rule.targetColumn})`,
                  rawValue: String(raw), rowJson,
                });
                continue;
              }
            }
          }
        }
      }

      // unique não-PK: alerta + carrega (qualidade de dado)
      if (hasRule(col, "unique") && !isPk) {
        const seen = seenUnique.get(col.source);
        if (seen) {
          const key = normalizeUniqueValue(col, raw);
          if (seen.has(key)) {
            rowAlerts.push({
              tableName: mapping.targetTable, sourceTable: mapping.sourceTable, rowIndex: i, sourcePk: pk,
              columnName: col.source, code: "DUPLICADO",
              message: `Valor duplicado em ${col.source}: ${String(raw)}. O registro foi carregado para correção.`,
              rawValue: String(raw), severity: "aviso", rowJson,
            });
          } else {
            // só marca como visto se não for rejeitado depois; mas vamos marcar aqui e desfazer não é trivial.
            // marcamos; duplicados seguintes também serão alertados.
            seen.add(key);
          }
        }
      }

      // se já definimos valor por FK nula, não sobrescrever
      if (!(col.target in data)) {
        data[col.target] = transformValue(col, raw);
      } else {
        // valor já setado (ex FK nula) - mantém
      }
    }

    // dedupe rejections/alerts por coluna+codigo
    const seenR = new Set<string>();
    const uniqueRej: RejectionRecord[] = [];
    for (const rej of rowRejections) {
      const k = `${rej.columnName}|${rej.ruleCode}`;
      if (seenR.has(k)) continue;
      seenR.add(k);
      uniqueRej.push(rej);
    }
    const seenA = new Set<string>();
    const uniqueAlerts: AlertRecord[] = [];
    for (const a of rowAlerts) {
      const k = `${a.columnName}|${a.code}`;
      if (seenA.has(k)) continue;
      seenA.add(k);
      uniqueAlerts.push(a);
    }

    if (uniqueRej.length > 0 || impossibleType) {
      rejected.push(...uniqueRej);
    } else {
      // commit unique keys for PK? pk already tracked
      seenPks.add(pk);
      // commit unique non-pk keys for accepted rows that were NOT duplicates? we already added on first sight.
      // but if it was a duplicate, we still loaded it (alert) - so don't add again.
      // Also for the first occurrence we added above. Good.
      // For the case where we added but row ended up rejected (impossibleType) - rare; rollback not worth complexity.
      accepted.push({
        sourceTable: mapping.sourceTable,
        targetTable: mapping.targetTable,
        rowIndex: i,
        sourcePk: pk,
        rowHash: rowHash(row, columnOrder),
        data,
        alerts: uniqueAlerts,
      });
      alerts.push(...uniqueAlerts);
    }
  }

  return { sourceTable: mapping.sourceTable, targetTable: mapping.targetTable, rowsRead: rows.length, accepted, rejected, alerts };
}

export function findAlertsForRow(
  rows: Record<string, unknown>[],
  mapping: TableMapping,
  context: ValidationContext,
  columnOrder: string[],
  rowIndex: number,
): { accepted: AcceptedRow | null; rejected: RejectionRecord[]; alerts: AlertRecord[] } {
  const result = validateTable(rows, mapping, context, columnOrder);
  const accepted = result.accepted.find((r) => r.rowIndex === rowIndex) ?? null;
  const rejected = result.rejected.filter((r) => r.rowIndex === rowIndex);
  const rowAlerts = result.alerts.filter((a) => a.rowIndex === rowIndex);
  return { accepted, rejected, alerts: rowAlerts };
}
