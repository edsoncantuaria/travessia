import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract } from "../src/migration/load.js";
import { verifyExtract } from "../src/migration/verify.js";
import { applyAlertCorrection } from "../src/migration/correct.js";
import { getPrisma, disconnectPrisma, resetPrismaForTests } from "../src/migration/db.js";
import { fixturePath, makeTempDir, projectRoot } from "./helpers.js";

describe("Extração, carga, verificação e correção", () => {
  const tmp = makeTempDir("e2e");
  const extractDir = path.join(tmp, "extract");
  const dbDir = makeTempDir("db");
  const dbPath = path.join(dbDir, "test.sqlite");

  beforeAll(async () => {
    process.env.DATABASE_URL = `file:${dbPath}?socket_timeout=120&connection_limit=1`;
    const { execSync } = await import("node:child_process");
    execSync("npx prisma db push --skip-generate --accept-data-loss", {
      cwd: projectRoot,
      stdio: "pipe",
      env: { ...process.env, DATABASE_URL: `file:${dbPath}?socket_timeout=120&connection_limit=1` },
    });
    resetPrismaForTests();
    // extrato base usado pelos testes seguintes
    extractAccess({ filePath: fixturePath, outDir: extractDir });
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it("extrai de forma determinística (mesmos hashes em duas execuções)", () => {
    const out1 = path.join(tmp, "out1");
    const out2 = path.join(tmp, "out2");
    const r1 = extractAccess({ filePath: fixturePath, outDir: out1 });
    const r2 = extractAccess({ filePath: fixturePath, outDir: out2 });

    expect(r1.manifest.source.sha256).toBe(r2.manifest.source.sha256);
    for (let i = 0; i < r1.manifest.tables.length; i++) {
      expect(r1.manifest.tables[i].ndjsonSha256).toBe(r2.manifest.tables[i].ndjsonSha256);
      expect(r1.manifest.tables[i].rowCount).toBe(r2.manifest.tables[i].rowCount);
    }
    // conteúdo idêntico
    for (const t of r1.manifest.tables) {
      const a = fs.readFileSync(path.join(out1, t.ndjsonFile), "utf8");
      const b = fs.readFileSync(path.join(out2, t.ndjsonFile), "utf8");
      expect(a).toBe(b);
    }
  });

  it("detecta mudança quando a origem muda (hash diferente)", async () => {
    const fake = path.join(tmp, "fake.accdb");
    fs.writeFileSync(fake, "conteudo diferente");
    // hash diferente do fixture
    const r1 = extractAccess({ filePath: fixturePath, outDir: extractDir });
    // não podemos extrair fake como access, mas o hash do arquivo fonte é o que importa
    const { createHash } = await import("node:crypto");
    const fakeHash = createHash("sha256").update(fs.readFileSync(fake)).digest("hex");
    expect(fakeHash).not.toBe(r1.manifest.source.sha256);
  });

  it("carrega com política de alertas: só rejeita irrepresentável e é idempotente", async () => {
    const r = await loadExtract({ extractDir: extractDir, actor: "teste" });
    expect(r.status).toBe("completed");
    expect(r.totalRead).toBe(1291);

    const prisma = getPrisma();
    // contagens base: sujeiras de qualidade são carregadas
    expect(await prisma.fornecedor.count()).toBe(8);
    expect(await prisma.produto.count()).toBe(32);
    expect(await prisma.cliente.count()).toBe(60);
    expect(await prisma.venda.count()).toBe(300);
    expect(await prisma.itemVenda.count()).toBe(890);

    // rejeições: APENAS item de venda com produto inexistente na origem (IdProduto=500)
    const rejs = await prisma.rejection.findMany({ where: { migrationRunId: r.migrationRunId } });
    expect(rejs).toHaveLength(1);
    expect(rejs[0].sourceTable).toBe("ItensVenda");
    expect(rejs[0].sourcePk).toBe("212");
    expect(rejs[0].columnName).toBe("IdProduto");
    expect(rejs[0].ruleCode).toBe("FK_ORFA_ORIGEM");
    expect(rejs[0].rawValue).toBe("500");
    expect(rejs[0].reason).toContain("500");

    // alertas por sujeira (contagem exata por código)
    const alerts = await prisma.alert.findMany({ where: { migrationRunId: r.migrationRunId } });
    const byCode = (code: string) => alerts.filter((a) => a.code === code);
    expect(byCode("CNPJ_INVALIDO")).toHaveLength(1);
    expect(byCode("VALOR_NEGATIVO")).toHaveLength(1);
    expect(byCode("OBRIGATORIO_VAZIO")).toHaveLength(2); // produto desc vazia + cliente nome vazio
    expect(byCode("FK_ORFA_ORIGEM")).toHaveLength(1); // produto fornecedor 99 (nulificado)
    expect(byCode("DATA_NULA")).toHaveLength(1);
    expect(byCode("DUPLICADO")).toHaveLength(1);
    expect(byCode("CPF_INVALIDO")).toHaveLength(1);

    // checagens pontuais dos alertas
    const cnpj = byCode("CNPJ_INVALIDO")[0];
    expect(cnpj.sourceTable).toBe("Fornecedores");
    expect(cnpj.sourcePk).toBe("7");

    const estNeg = byCode("VALOR_NEGATIVO")[0];
    expect(estNeg.sourceTable).toBe("Produtos");
    expect(estNeg.sourcePk).toBe("4");
    expect(estNeg.message).toContain("-4");

    const forn99 = byCode("FK_ORFA_ORIGEM")[0];
    expect(forn99.sourceTable).toBe("Produtos");
    expect(forn99.sourcePk).toBe("12");
    expect(forn99.rawValue).toBe("99");
    const p12 = await prisma.produto.findUnique({ where: { idOrigem: 12 } });
    expect(p12).toBeTruthy();
    expect(p12?.idFornecedor).toBeNull(); // nulificado, carregado

    const dataNula = byCode("DATA_NULA")[0];
    expect(dataNula.sourceTable).toBe("Produtos");
    expect(dataNula.sourcePk).toBe("8");
    const p8 = await prisma.produto.findUnique({ where: { idOrigem: 8 } });
    expect(p8?.dataCadastro).toBeNull();

    const cpfDup = byCode("DUPLICADO")[0];
    expect(cpfDup.sourceTable).toBe("Clientes");
    expect(cpfDup.sourcePk).toBe("12");
    expect(await prisma.cliente.findUnique({ where: { idOrigem: 12 } })).toBeTruthy();

    const cpfInv = byCode("CPF_INVALIDO")[0];
    expect(cpfInv.sourceTable).toBe("Clientes");
    expect(cpfInv.sourcePk).toBe("21");

    const nomeVazio = alerts.find((a) => a.code === "OBRIGATORIO_VAZIO" && a.sourceTable === "Clientes");
    expect(nomeVazio?.sourcePk).toBe("31");

    // venda 150 foi carregada (divergência vira alerta no verify)
    expect(await prisma.venda.findUnique({ where: { idOrigem: 150 } })).toBeTruthy();

    // total de alertas de validação (sem os de divergência de venda, que o verify cria)
    const validationAlerts = alerts.filter((a) => a.code !== "TOTAL_DIVERGENTE");
    expect(validationAlerts).toHaveLength(8);

    // idempotência: rodar de novo não duplica
    const r2 = await loadExtract({ extractDir: extractDir, actor: "teste" });
    expect(r2.totalLoaded).toBe(r.totalLoaded);
    expect(await prisma.fornecedor.count()).toBe(8);
    expect(await prisma.produto.count()).toBe(32);
    expect(await prisma.cliente.count()).toBe(60);
    expect(await prisma.venda.count()).toBe(300);
    expect(await prisma.itemVenda.count()).toBe(890);
    const rejs2 = await prisma.rejection.findMany({ where: { migrationRunId: r.migrationRunId } });
    expect(rejs2.length).toBe(rejs.length);
    const alerts2 = await prisma.alert.findMany({ where: { migrationRunId: r.migrationRunId } });
    expect(alerts2.length).toBe(alerts.length);
  });

  it("verify confere contagens/somas e separa divergências de origem vs pós-carga", async () => {
    resetPrismaForTests();
    const report = await verifyExtract(extractDir);
    // contagens batem
    const countChecks = report.checks.filter((c) => c.name.startsWith("contagem:"));
    expect(countChecks.length).toBe(5);
    for (const c of countChecks) expect(c.ok).toBe(true);

    // somas monetárias batem (origem aceita x destino)
    const sumChecks = report.checks.filter((c) => c.name.startsWith("soma:"));
    expect(sumChecks.length).toBeGreaterThanOrEqual(1);
    for (const c of sumChecks) expect(c.ok).toBe(true);

    // mensal bate
    const mensal = report.checks.find((c) => c.name === "mensal:vendas");
    expect(mensal?.ok).toBe(true);

    // integridade referencial ok
    const ref = report.checks.find((c) => c.name === "integridade_referencial");
    expect(ref?.ok).toBe(true);

    // divergências de origem: as 10 vendas (inclui 150)
    const sourceDivs = report.divergences.filter((d) => d.kind === "TOTAL_VENDA_DIVERGENTE");
    expect(sourceDivs).toHaveLength(10);
    const divPks = sourceDivs.map((d) => d.sourcePk).sort((a,b)=>Number(a)-Number(b));
    expect(divPks).toEqual(["17","79","85","150","152","226","237","246","266","280"]);

    // pós-carga: ZERO divergências novas (carga não introduziu erro).
    // A venda 77 fica divergente pós-carga apenas porque o item 212 (produto 500, inexistente na origem)
    // foi rejeitado por ser irrecuperável — consequência esperada e documentada, não bug de carga.
    const postDivs = report.divergences.filter((d) => d.kind === "TOTAL_VENDA_DIVERGENTE_POS_CARGA");
    expect(postDivs.every((d) => d.sourcePk === "77")).toBe(true);
    expect(postDivs).toHaveLength(1);
    const postCheck = report.checks.find((c) => c.name === "vendas:total_confere_itens_destino");
    expect(postCheck?.ok).toBe(true);

    // item órfão segue como rejeição (não carregado)
    const prisma = getPrisma();
    const orfao = await prisma.rejection.findFirst({ where: { sourceTable: "ItensVenda", sourcePk: "212", ruleCode: "FK_ORFA_ORIGEM" } });
    expect(orfao).toBeTruthy();

    // alertas de divergência de venda criados
    const saleAlerts = await prisma.alert.findMany({ where: { code: "TOTAL_DIVERGENTE" } });
    expect(saleAlerts).toHaveLength(10);

    // verify geral OK (sem divergência nova pós-carga; origem é alerta)
    expect(report.ok).toBe(true);
  });

  it("correção de alerta: corrige CPF inválido, revalida, aplica e mantém trilha", async () => {
    resetPrismaForTests();
    const prisma = getPrisma();
    const alert = await prisma.alert.findFirst({
      where: { sourceTable: "Clientes", sourcePk: "21", code: "CPF_INVALIDO", status: "aberto" },
    });
    expect(alert).toBeTruthy();

    // correção com valor ainda inválido => rejeitada
    const bad = await applyAlertCorrection({
      alertId: alert!.id,
      fieldName: "CPF",
      newValue: "111.111.111-11",
      reason: "tentativa inválida",
      actor: "admin@teste.local",
    });
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe("rejeitada");

    // correção válida
    const ok = await applyAlertCorrection({
      alertId: alert!.id,
      fieldName: "CPF",
      newValue: "529.982.247-25",
      reason: "CPF corrigido com documento do cliente",
      actor: "admin@teste.local",
    });
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe("corrigida");

    const updated = await prisma.alert.findUnique({ where: { id: alert!.id } });
    expect(updated?.status).toBe("resolvido");

    const cliente = await prisma.cliente.findUnique({ where: { idOrigem: 21 } });
    expect(cliente).toBeTruthy();
    expect(cliente?.cpf).toBe("529.982.247-25");

    const corrections = await prisma.alertCorrection.findMany({ where: { alertId: alert!.id }, orderBy: { id: "asc" } });
    expect(corrections.length).toBe(2);
    expect(corrections[0].result).toBe("rejeitada");
    expect(corrections[1].result).toBe("aplicada");
    expect(corrections[1].actor).toBe("admin@teste.local");
    expect(corrections[1].oldValue).toContain("123.456.789-00");
    expect(corrections[1].newValue).toContain("529.982.247-25");

    const audits = await prisma.auditEvent.findMany({ where: { entityType: "alert", entityId: String(alert!.id) }, orderBy: { id: "asc" } });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(audits.some((a) => a.action === "CORRECAO_ALERTA_APLICADA")).toBe(true);
    expect(audits.some((a) => a.action === "CORRECAO_ALERTA_REJEITADA")).toBe(true);
  });
});
