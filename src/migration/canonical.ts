export function canonicalizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { __bytes_b64: value.toString("base64") };
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = canonicalizeValue(obj[key]);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

/** NDJSON determinístico: uma linha JSON por registro, na ordem dada. */
export function toNdjson(rows: Record<string, unknown>[], columns: string[]): string {
  const lines = rows.map((row) => {
    const ordered: Record<string, unknown> = {};
    for (const col of columns) {
      ordered[col] = canonicalizeValue(row[col] ?? null);
    }
    return JSON.stringify(ordered);
  });
  return lines.join("\n") + (lines.length > 0 ? "\n" : "");
}

export function parseNdjson(content: string): Record<string, unknown>[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  return trimmed.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
}
