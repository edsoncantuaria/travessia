import fs from "node:fs";
import path from "node:path";

export function ensureDatabaseUrl(): void {
  const defaultAbs = path.resolve("data/travessia.sqlite");
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = `file:${defaultAbs}`;
  } else if (process.env.DATABASE_URL.startsWith("file:")) {
    const raw = process.env.DATABASE_URL.slice("file:".length);
    if (!path.isAbsolute(raw)) {
      process.env.DATABASE_URL = `file:${defaultAbs}`;
    }
  }
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl.startsWith("file:")) {
    const filePath = dbUrl.replace("file:", "");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
}
