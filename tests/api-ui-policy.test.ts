import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import request from "supertest";
import hbs from "hbs";
import { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import cookieParser from "cookie-parser";
import { AppModule } from "../src/app.module.js";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract } from "../src/migration/load.js";
import { getPrisma, disconnectPrisma, resetPrismaForTests } from "../src/migration/db.js";
import { fixturePath, makeTempDir, projectRoot } from "./helpers.js";
import { textos } from "../src/textos.js";

const handlebarsOf = (h: unknown) => (h as { handlebars: typeof import("handlebars") }).handlebars;

describe("API (auth, papéis, paginação, filtros, auditoria)", () => {
  let app: INestApplication;
  let server: Parameters<typeof request>[0];
  const tmp = makeTempDir("api");
  const extractDir = path.join(tmp, "extract");
  const dbDir = makeTempDir("api-db");
  const dbPath = path.join(dbDir, "test.sqlite");
  let adminCookie = "";
  let leituraCookie = "";
  let runId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${dbPath}?socket_timeout=120&connection_limit=1`;
    process.env.AUTH_SECRET = "test-secret";
    process.env.ADMIN_EMAIL = "admin@travessia.local";
    process.env.ADMIN_PASSWORD = "travessia123";
    process.env.READER_EMAIL = "leitura@travessia.local";
    process.env.READER_PASSWORD = "travessia123";
    process.env.LOGIN_RATE_LIMIT = "100";
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: projectRoot,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: `file:${dbPath}?socket_timeout=120&connection_limit=1` },
    });
    resetPrismaForTests();
    extractAccess({ filePath: fixturePath, outDir: extractDir });
    const summary = await loadExtract({ extractDir, actor: "teste" });
    runId = summary.migrationRunId;

    app = await NestFactory.create(AppModule, { logger: false });
    app.use(cookieParser());
    await app.init();
    server = app.getHttpServer();

    const loginAdmin = await request(server).post("/api/auth/login").send({ email: "admin@travessia.local", password: "travessia123" });
    expect(loginAdmin.status).toBe(201);
    adminCookie = (loginAdmin.headers["set-cookie"]?.[0] ?? "").split(";")[0];

    const loginLeitura = await request(server).post("/api/auth/login").send({ email: "leitura@travessia.local", password: "travessia123" });
    expect(loginLeitura.status).toBe(201);
    leituraCookie = (loginLeitura.headers["set-cookie"]?.[0] ?? "").split(";")[0];
  });

  afterAll(async () => {
    await app?.close();
    await disconnectPrisma();
  });

  it("login inválido retorna 401", async () => {
    const res = await request(server).post("/api/auth/login").send({ email: "admin@travessia.local", password: "errada" });
    expect(res.status).toBe(401);
  });

  it("sem sessão retorna 401/redirect em rotas protegidas", async () => {
    const res = await request(server).get("/api/migrations");
    expect([401, 403]).toContain(res.status);
  });

  it("leitura não pode corrigir alerta (papel)", async () => {
    const prisma = getPrisma();
    const alert = await prisma.alert.findFirst({ where: { code: "CPF_INVALIDO" } });
    const res = await request(server)
      .post(`/api/migrations/${runId}/alerts/${alert!.id}/correct`)
      .set("Cookie", leituraCookie)
      .send({ fieldName: "CPF", newValue: "529.982.247-25", reason: "teste" });
    expect([401, 403]).toContain(res.status);
  });

  it("admin corrige alerta com sucesso", async () => {
    const prisma = getPrisma();
    const alert = await prisma.alert.findFirst({ where: { code: "CPF_INVALIDO", status: "aberto" } });
    const res = await request(server)
      .post(`/api/migrations/${runId}/alerts/${alert!.id}/correct`)
      .set("Cookie", adminCookie)
      .send({ fieldName: "CPF", newValue: "529.982.247-25", reason: "Correção via API" });
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
  });

  it("lista rejeições com paginação e filtro", async () => {
    const res = await request(server)
      .get(`/api/migrations/${runId}/rejections?page=1&pageSize=10&status=pendente`)
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.rows.length).toBe(1);
    expect(res.body.rows[0].sourcePk).toBe("212");
  });

  it("lista alertas com filtro por código", async () => {
    const res = await request(server)
      .get(`/api/migrations/${runId}/alerts?code=VALOR_NEGATIVO`)
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect(res.body.rows[0].sourcePk).toBe("4");
  });

  it("auditoria é somente leitura (sem POST)", async () => {
    const res = await request(server)
      .post(`/api/migrations/${runId}/audit`)
      .set("Cookie", adminCookie)
      .send({ qualquer: "coisa" });
    // não existe rota de escrita; deve ser 404 ou 405
    expect([404, 405]).toContain(res.status);
  });

  it("auditoria lista eventos e contém correção", async () => {
    const res = await request(server)
      .get(`/api/migrations/${runId}/audit?page=1&pageSize=200`)
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    const actions = res.body.rows.map((r: { action: string }) => r.action);
    expect(actions).toContain("CORRECAO_ALERTA_APLICADA");
  });

  it("rate limit só no login (listar migrações não é limitado)", async () => {
    for (let i = 0; i < 30; i++) {
      const res = await request(server).get("/api/migrations").set("Cookie", adminCookie);
      expect(res.status).toBe(200);
    }
  });

  it("reprocessamento mantém correção do usuário", async () => {
    const prisma = getPrisma();
    const before = await prisma.cliente.findUnique({ where: { idOrigem: 21 } });
    expect(before?.cpf).toBe("529.982.247-25"); // corrigido antes
    await loadExtract({ extractDir, actor: "reprocesso" });
    const after = await prisma.cliente.findUnique({ where: { idOrigem: 21 } });
    expect(after?.cpf).toBe("529.982.247-25"); // preservado
    const alert = await prisma.alert.findFirst({ where: { code: "CPF_INVALIDO", sourcePk: "21" } });
    expect(alert?.status).toBe("resolvido");
  });
});

describe("Telas renderizadas sem inglês de interface/estado", () => {
  it("textos pt-BR não contêm palavras proibidas como rótulos visíveis", () => {
    const forbidden = ["completed", "pending", "failed", "rejected", "verify", "status", "source", "target", "error"];
    const values: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") values.push(v.toLowerCase());
      else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach(walk);
    };
    walk(textos);
    const blob = values.join(" ");
    for (const w of forbidden) {
      expect(blob.includes(w), `texto visível contém "${w}"`).toBe(false);
    }
  });

  it("templates renderizados não mostram inglês de interface/estado", async () => {
    // registra helpers mínimos
    hbs.registerHelper("eq", (a: unknown, b: unknown) => a === b);
    hbs.registerHelper("gt", (a: unknown, b: unknown) => Number(a) > Number(b));
    hbs.registerHelper("add1", (a: unknown) => Number(a) + 1);
    hbs.registerHelper("shortHash", (v: unknown) => { const s = String(v ?? ""); const c = s.startsWith("run_") ? s.slice(4) : s; return c.slice(0, 10); });
    hbs.registerHelper("centsBRL", (v: unknown) => `R$ ${(Number(v)/100).toFixed(2).replace('.', ',')}`);
    hbs.registerHelper("dateBR", (v: unknown) => String(v ?? ""));
    hbs.registerHelper("json", (v: unknown) => JSON.stringify(v));
    hbs.registerHelper("or", (...args: unknown[]) => args.slice(0, -1).some(Boolean));
    hbs.registerHelper("statusLabel", (v: unknown) => {
      const map: Record<string,string> = { completed: "Concluída", running: "Em andamento", failed: "Falhou", ok: "CONFERIDO", partial: "PENDENTE", error: "DIVERGENTE", pendente: "PENDENTE", corrigida: "CORRIGIDA", aberto: "ABERTO", resolvido: "RESOLVIDO" };
      return map[String(v ?? "")] ?? String(v ?? "");
    });

    const viewsDir = path.resolve(projectRoot, "views");
    const partialsDir = path.join(viewsDir, "partials");
    for (const f of fs.readdirSync(partialsDir)) {
      if (f.endsWith(".hbs")) {
        handlebarsOf(hbs).registerPartial(f.replace(/\.hbs$/, ""), fs.readFileSync(path.join(partialsDir, f), "utf8"));
      }
    }

    const template = (name: string) => fs.readFileSync(path.join(viewsDir, name), "utf8");
    const compile = (name: string) => handlebarsOf(hbs).compile(template(name));

    const fakeRun = {
      id: "run_abcdef1234567890abcd", runLabel: "Execução nº 1", status: "completed", statusLabel: "Concluída",
      sourceFile: "mercearia-horizonte.accdb", sourceHash: "abc123def456abc123def456",
      tableResults: [
        { sourceTable: "Clientes", targetTable: "clientes", rowsRead: 60, rowsLoaded: 60, rowsRejected: 0, rowsAlerted: 3, status: "ok" },
        { sourceTable: "ItensVenda", targetTable: "itens_venda", rowsRead: 891, rowsLoaded: 890, rowsRejected: 1, rowsAlerted: 0, status: "partial" },
      ],
      divergences: [],
      _count: { divergences: 0, alerts: 18, rejections: 1 },
    };

    const pages: Array<{ name: string; html: string }> = [];
    pages.push({ name: "home", html: compile("home.hbs")({ t: textos, user: { name: "Admin", role: "admin" }, path: "/", latest: fakeRun, totalRead: 1291, totalLoaded: 1290, totalRejected: 1, openAlerts: 18, monthly: [] }) });
    pages.push({ name: "migration", html: compile("migration.hbs")({ t: textos, user: { name: "Admin", role: "admin" }, path: "/", run: fakeRun, totalRead: 1291, totalLoaded: 1290, totalRejected: 1, monthly: [] }) });
    pages.push({ name: "rejections", html: compile("rejections.hbs")({ t: textos, user: { name: "Admin", role: "admin" }, path: "/", run: fakeRun, rejections: [{ id: 1, sourceTable: "ItensVenda", rowIndex: 211, sourcePk: "212", columnName: "IdProduto", ruleCode: "FK_ORFA_ORIGEM", reason: "Referência inexistente", rawValue: "500", status: "pendente" }], total: 1, page: 1, totalPages: 1, tableName: "", status: "", q: "", hasPrev: false, hasNext: false, prevPage: 0, nextPage: 2 }) });
    pages.push({ name: "alerts", html: compile("alerts.hbs")({ t: textos, user: { name: "Admin", role: "admin" }, path: "/", run: fakeRun, alerts: [{ id: 1, sourceTable: "Clientes", rowIndex: 20, sourcePk: "21", columnName: "CPF", code: "CPF_INVALIDO", message: "CPF inválido: 123.456.789-00", rawValue: "123.456.789-00", status: "aberto" }], total: 1, page: 1, totalPages: 1, tableName: "", status: "", code: "", q: "", hasPrev: false, hasNext: false, prevPage: 0, nextPage: 2 }) });
    pages.push({ name: "audit", html: compile("audit.hbs")({ t: textos, user: { name: "Admin", role: "admin" }, path: "/", run: fakeRun, events: [{ createdAt: new Date().toISOString(), actor: "admin@travessia.local", action: "CORRECAO_ALERTA_APLICADA", entityType: "alert", entityId: "1", beforeJson: "{}", afterJson: "{}", detail: "ok" }], total: 1, page: 1, totalPages: 1, hasPrev: false, hasNext: false, prevPage: 0, nextPage: 2 }) });

    const forbidden = ["completed", "pending", "failed", "rejected", "verify", " run_", "status", "source", "target", "error"];
    for (const p of pages) {
      // remove atributos técnicos (title/id/data-testid) para avaliar texto visível
      const visible = p.html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/\s(title|data-testid|href|id|class|aria-[a-z-]+)="[^"]*"/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .toLowerCase();
      for (const w of forbidden) {
        expect(visible.includes(w), `tela ${p.name} contém palavra proibida "${w}"`).toBe(false);
      }
    }
  });
});
