import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { inspectAccess, readTableRows, sha256String } from "./access-reader.js";
import { canonicalizeValue } from "./canonical.js";
import type { MigrationPlan } from "./plan.js";
import { buildDefaultPlan } from "./plan.js";

export interface ManifestTable {
  sourceTable: string;
  targetTable: string;
  rowCount: number;
  columns: string[];
  ndjsonFile: string;
  ndjsonSha256: string;
}

export interface ExtractManifest {
  format: "travessia-extract-v1";
  toolVersion: string;
  extractedAt: string;
  source: {
    fileName: string;
    filePath: string;
    fileSize: number;
    sha256: string;
  };
  planFile: string;
  planSha256: string;
  tables: ManifestTable[];
  totalRows: number;
}

function readToolVersion(): string {
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export interface ExtractResult {
  outDir: string;
  manifest: ExtractManifest;
}

export function extractAccess(options: {
  filePath: string;
  outDir: string;
  plan?: MigrationPlan;
  planPath?: string;
}): ExtractResult {
  const filePath = path.resolve(options.filePath);
  const outDir = path.resolve(options.outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const info = inspectAccess(filePath);
  const plan = options.plan ?? buildDefaultPlan(filePath);
  const planContent = options.planPath && fs.existsSync(options.planPath)
    ? fs.readFileSync(options.planPath, "utf8")
    : YAML.stringify(plan);
  const planSha256 = sha256String(planContent);

  // write plan copy for traceability
  const planOut = path.join(outDir, "mapping.yml");
  fs.writeFileSync(planOut, planContent, "utf8");

  const tables: ManifestTable[] = [];
  let totalRows = 0;

  for (const tableMap of plan.tables) {
    const rows = readTableRows(filePath, tableMap.sourceTable);
    const columns = (info.tables.find((t) => t.name === tableMap.sourceTable)?.columns ?? []).map((c) => c.name);
    // Use column order from actual table; fallback to mapping
    const colOrder = columns.length > 0 ? columns : tableMap.columns.map((c) => c.source);

    // Normalize rows to canonical column order
    const normalized = rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const col of colOrder) out[col] = canonicalizeValue(row[col] ?? null);
      return out;
    });

    const ndjson = toNdjsonFromNormalized(normalized, colOrder);
    const fileName = `${tableMap.sourceTable}.ndjson`;
    fs.writeFileSync(path.join(outDir, fileName), ndjson, "utf8");
    const ndjsonSha256 = sha256String(ndjson);

    tables.push({
      sourceTable: tableMap.sourceTable,
      targetTable: tableMap.targetTable,
      rowCount: rows.length,
      columns: colOrder,
      ndjsonFile: fileName,
      ndjsonSha256,
    });
    totalRows += rows.length;
  }

  const manifest: ExtractManifest = {
    format: "travessia-extract-v1",
    toolVersion: readToolVersion(),
    extractedAt: new Date().toISOString(),
    source: {
      fileName: info.fileName,
      filePath,
      fileSize: info.fileSize,
      sha256: info.sha256,
    },
    planFile: "mapping.yml",
    planSha256,
    tables,
    totalRows,
  };

  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return { outDir, manifest };
}

function toNdjsonFromNormalized(rows: Record<string, unknown>[], columns: string[]): string {
  const lines = rows.map((row) => {
    const ordered: Record<string, unknown> = {};
    for (const col of columns) ordered[col] = row[col] ?? null;
    return JSON.stringify(ordered);
  });
  return lines.join("\n") + (lines.length > 0 ? "\n" : "");
}


