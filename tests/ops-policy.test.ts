import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract } from "../src/migration/load.js";
import { buildDefaultPlan } from "../src/migration/plan.js";
import { getPrisma, disconnectPrisma, resetPrismaForTests } from "../src/migration/db.js";
import { fixturePath, makeTempDir, projectRoot } from "./helpers.js";

describe("Ordem, rollback e desempenho", () => {
  const tmp = makeTempDir("ops");
  const extractDir = path.join(tmp, "extract");
  const dbDir = makeTempDir("ops-db");
  const dbPath = path.join(dbDir, "test.sqlite");

  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${dbPath}?socket_timeout=120&connection_limit=1`;
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: projectRoot,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: `file:${dbPath}?socket_timeout=120&connection_limit=1` },
    });
    resetPrismaForTests();
    extractAccess({ filePath: fixturePath, outDir: extractDir });
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it("ordem de dependências é respeitada no plano", () => {
    const plan = buildDefaultPlan(fixturePath);
    const names = plan.tables.sort((a,b)=>a.loadOrder-b.loadOrder).map((t) => t.sourceTable);
    expect(names).toEqual(["Fornecedores", "Produtos", "Clientes", "Vendas", "ItensVenda"]);
  });

  it("carga da fixture completa em menos de 15s", async () => {
    const t0 = Date.now();
    const res = await loadExtract({ extractDir, actor: "perf" });
    const ms = Date.now() - t0;
    expect(res.totalRead).toBe(1291);
    expect(ms).toBeLessThan(15000);
  });

  it("reexecução não duplica (idempotência)", async () => {
    const before = await getPrisma().itemVenda.count();
    await loadExtract({ extractDir, actor: "perf2" });
    const after = await getPrisma().itemVenda.count();
    expect(after).toBe(before);
  });

  it("rollback por tabela: falha em tabela não apaga tabelas anteriores", async () => {
    // Cria um extrato adulterado: adiciona em ItensVenda uma linha que passa na validação
    // (alerta de obrigatório vazio) mas falha no DB (idVenda nulo em coluna não-nulável).
    const tmp2 = makeTempDir("ops-rb");
    const extractDir2 = path.join(tmp2, "extract");
    fs.mkdirSync(extractDir2, { recursive: true });
    for (const f of fs.readdirSync(extractDir)) fs.copyFileSync(path.join(extractDir, f), path.join(extractDir2, f));
    const itensPath = path.join(extractDir2, "ItensVenda.ndjson");
    const badRow = JSON.stringify({ IdItem: 99999, IdVenda: null, IdProduto: 1, Quantidade: 1, PrecoUnit: "1.0000" });
    fs.appendFileSync(itensPath, badRow + "\n");
    const manifest = JSON.parse(fs.readFileSync(path.join(extractDir2, "manifest.json"), "utf8"));
    const it = manifest.tables.find((t: { sourceTable: string }) => t.sourceTable === "ItensVenda");
    it.rowCount = it.rowCount + 1;
    fs.writeFileSync(path.join(extractDir2, "manifest.json"), JSON.stringify(manifest));

    const dbDir2 = makeTempDir("ops-rb-db");
    const dbPath2 = path.join(dbDir2, "test.sqlite");
    process.env.DATABASE_URL = `file:${dbPath2}?socket_timeout=120&connection_limit=1`;
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: projectRoot,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: `file:${dbPath2}?socket_timeout=120&connection_limit=1` },
    });
    resetPrismaForTests();

    const res = await loadExtract({ extractDir: extractDir2, actor: "rollback" });
    const prisma = getPrisma();
    // tabelas anteriores carregadas
    expect(await prisma.fornecedor.count()).toBe(8);
    expect(await prisma.produto.count()).toBe(32);
    expect(await prisma.cliente.count()).toBe(60);
    expect(await prisma.venda.count()).toBe(300);
    // itens venda falhou => rollback da tabela (0 carregados)
    expect(await prisma.itemVenda.count()).toBe(0);
    const itemResult = res.tables.find((t) => t.sourceTable === "ItensVenda");
    expect(itemResult?.status).toBe("error");
    expect(itemResult?.rowsLoaded).toBe(0);
  });
});
