import { defineConfig } from "@playwright/test";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const dbPath = path.join(root, "data", "e2e.sqlite");

export default defineConfig({
  testDir: ".",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:18070",
    headless: true,
    trace: "off",
    screenshot: "off",
  },
  webServer: {
    command: `rm -f ${dbPath} && npx prisma db push --skip-generate && npx tsx src/main.ts`,
    url: "http://127.0.0.1:18070/login",
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: root,
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: "18070",
      DATABASE_URL: `file:${dbPath}`,
      SESSION_SECRET: "e2e-secret-travessia",
      LOGIN_RATE_LIMIT: "1000",
      LOGIN_RATE_WINDOW_MS: "60000",
    },
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
  ],
});
