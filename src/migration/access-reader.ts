import MDBReader from "mdb-reader";
import fs from "node:fs";
import crypto from "node:crypto";

export type AccessColumnType =
  | "boolean" | "byte" | "integer" | "long" | "currency" | "float" | "double"
  | "datetime" | "binary" | "text" | "ole" | "memo" | "repid" | "numeric"
  | "complex" | "bigint" | "datetimextended";

export interface AccessColumnInfo {
  name: string;
  type: AccessColumnType;
  nullable: boolean;
  size: number;
  precision?: number;
  scale?: number;
}

export interface AccessTableInfo {
  name: string;
  rowCount: number;
  columns: AccessColumnInfo[];
}

export interface AccessDatabaseInfo {
  filePath: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  tables: AccessTableInfo[];
}

export type AccessRow = Record<string, unknown>;

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

export function sha256String(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function readAccessFile(filePath: string): { reader: MDBReader; buffer: Buffer; sha256: string } {
  const buffer = fs.readFileSync(filePath);
  const reader = new MDBReader(buffer);
  return { reader, buffer, sha256: sha256Buffer(buffer) };
}

export function inspectAccess(filePath: string): AccessDatabaseInfo {
  const { reader, sha256 } = readAccessFile(filePath);
  const stat = fs.statSync(filePath);
  const names = reader.getTableNames();
  const tables: AccessTableInfo[] = names.map((name) => {
    const table = reader.getTable(name);
    const columns: AccessColumnInfo[] = table.getColumns().map((col) => ({
      name: col.name,
      type: col.type as AccessColumnType,
      nullable: col.nullable,
      size: col.size,
      ...(col.precision !== undefined ? { precision: col.precision } : {}),
      ...(col.scale !== undefined ? { scale: col.scale } : {}),
    }));
    return { name, rowCount: table.rowCount, columns };
  });
  return {
    filePath,
    fileName: filePath.split("/").pop() ?? filePath,
    fileSize: stat.size,
    sha256,
    tables,
  };
}

export function readTableRows(filePath: string, tableName: string): AccessRow[] {
  const { reader } = readAccessFile(filePath);
  const table = reader.getTable(tableName);
  return table.getData() as AccessRow[];
}

export function readAllTables(filePath: string): Record<string, AccessRow[]> {
  const { reader } = readAccessFile(filePath);
  const names = reader.getTableNames();
  const result: Record<string, AccessRow[]> = {};
  for (const name of names) {
    result[name] = reader.getTable(name).getData() as AccessRow[];
  }
  return result;
}
