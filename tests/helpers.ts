import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const projectRoot = path.resolve(import.meta.dirname, "..");
export const fixturePath = path.join(projectRoot, "fixtures", "mercearia-horizonte.accdb");

export function makeTempDir(prefix: string): string {
  const dir = path.join(projectRoot, "data", "test-tmp", `${prefix}-${randomUUID()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function setupTestDb(): string {
  const dir = makeTempDir("db");
  const dbPath = path.join(dir, "test.sqlite");
  process.env.DATABASE_URL = `file:${dbPath}?socket_timeout=120&connection_limit=1`;
  execSync("npx prisma db push --skip-generate", {
    cwd: projectRoot,
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: `file:${dbPath}?socket_timeout=120&connection_limit=1` },
  });
  return dbPath;
}
