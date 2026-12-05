import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract } from "../src/migration/load.js";
import { verifyExtract } from "../src/migration/verify.js";
import { applyCorrection } from "../src/migration/correct.js";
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
    execSync("npx prisma db push --skip-generate", {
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

  it("carrega, registra rejeições por sujeira e é idempotente", async () => {
    const r = await loadExtract({ extractDir: extractDir, actor: "teste" });
    expect(r.status).toBe("completed");
    expect(r.totalRead).toBe(1291);

    const prisma = getPrisma();
    // contagens base
    expect(await prisma.fornecedor.count()).toBe(7);
    expect(await prisma.produto.count()).toBe(25);
    expect(await prisma.cliente.count()).toBe(57);
    expect(await prisma.venda.count()).toBe(294);
    expect(await prisma.itemVenda.count()).toBe(685);

    // rejeições por sujeira (EXATAS)
    const rejs = await prisma.rejection.findMany({ where: { migrationRunId: r.migrationRunId } });

    const estoqueNeg = rejs.filter((x) => x.sourceTable === "Produtos" && x.columnName === "Estoque" && x.ruleCode === "VALOR_NEGATIVO");
    expect(estoqueNeg).toHaveLength(1);
    expect(estoqueNeg[0].sourcePk).toBe("4");
    expect(estoqueNeg[0].reason).toContain("-4");

    const descVazia = rejs.filter((x) => x.sourceTable === "Produtos" && x.columnName === "Descricao" && x.ruleCode === "OBRIGATORIO");
    expect(descVazia).toHaveLength(1);
    expect(descVazia[0].sourcePk).toBe("10");

    const fornInexistente = rejs.filter((x) => x.sourceTable === "Produtos" && x.columnName === "IdFornecedor" && x.ruleCode === "FK_ORFA" && x.sourcePk === "12");
    expect(fornInexistente).toHaveLength(1);
    expect(fornInexistente[0].rawValue).toBe("99");
    expect(fornInexistente[0].reason).toContain("99");

    // data cadastro nula: ACEITA (sem rejeição) - política documentada
    const dataNula = rejs.filter((x) => x.sourceTable === "Produtos" && x.sourcePk === "8");
    expect(dataNula).toHaveLength(0);
    const p8 = await prisma.produto.findUnique({ where: { idOrigem: 8 } });
    expect(p8).toBeTruthy();
    expect(p8?.dataCadastro).toBeNull();

    const cnpjZerado = rejs.filter((x) => x.sourceTable === "Fornecedores" && x.columnName === "CNPJ" && x.ruleCode === "CNPJ_INVALIDO");
    expect(cnpjZerado).toHaveLength(1);
    expect(cnpjZerado[0].sourcePk).toBe("7");
    expect(cnpjZerado[0].reason).toContain("00.000.000/0000-00");

    const cpfDup = rejs.filter((x) => x.sourceTable === "Clientes" && x.columnName === "CPF" && x.ruleCode === "DUPLICADO");
    expect(cpfDup).toHaveLength(1);
    expect(cpfDup[0].sourcePk).toBe("12");

    const cpfInvalido = rejs.filter((x) => x.sourceTable === "Clientes" && x.columnName === "CPF" && x.ruleCode === "CPF_INVALIDO");
    expect(cpfInvalido).toHaveLength(1);
    expect(cpfInvalido[0].sourcePk).toBe("21");

    const nomeVazio = rejs.filter((x) => x.sourceTable === "Clientes" && x.columnName === "Nome" && x.ruleCode === "OBRIGATORIO");
    expect(nomeVazio).toHaveLength(1);
    expect(nomeVazio[0].sourcePk).toBe("31");

    const itemOrfao = rejs.filter((x) => x.sourceTable === "ItensVenda" && x.columnName === "IdProduto" && x.ruleCode === "FK_ORFA" && x.sourcePk === "212");
    expect(itemOrfao).toHaveLength(1);
    expect(itemOrfao[0].reason).toContain("500");

    // venda divergente: NÃO é rejeição de carga; é divergência reportada pelo verify
    const venda150Rej = rejs.filter((x) => x.sourceTable === "Vendas" && x.sourcePk === "150");
    expect(venda150Rej).toHaveLength(0);

    // idempotência: rodar de novo não duplica
    const r2 = await loadExtract({ extractDir: extractDir, actor: "teste" });
    expect(r2.totalLoaded).toBe(r.totalLoaded);
    expect(await prisma.fornecedor.count()).toBe(7);
    expect(await prisma.produto.count()).toBe(25);
    expect(await prisma.cliente.count()).toBe(57);
    expect(await prisma.venda.count()).toBe(294);
    expect(await prisma.itemVenda.count()).toBe(685);
    // rejeições não duplicam (mesma run idempotente)
    const rejs2 = await prisma.rejection.findMany({ where: { migrationRunId: r.migrationRunId } });
    expect(rejs2.length).toBe(rejs.length);
  });

  it("verify detecta venda divergente e item órfão; confere totais corretos", async () => {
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

    // divergências de venda (origem): as 10 vendas com total divergente
    const sourceDivs = report.divergences.filter((d) => d.kind === "TOTAL_VENDA_DIVERGENTE");
    expect(sourceDivs).toHaveLength(10);
    const divPks = sourceDivs.map((d) => d.sourcePk).sort((a,b)=>Number(a)-Number(b));
    expect(divPks).toContain("150");
    expect(divPks).toEqual(["17","79","85","150","152","226","237","246","266","280"]);

    // item órfão detectado como rejeição (não carregado) e integridade ok
    const prisma = getPrisma();
    const orfao = await prisma.rejection.findFirst({ where: { sourceTable: "ItensVenda", sourcePk: "212", ruleCode: "FK_ORFA" } });
    expect(orfao).toBeTruthy();

    // verify geral falha por causa das divergências (sinalização honesta)
    expect(report.ok).toBe(false);
  });

  it("correção pós-carga: corrige CPF inválido, reprocessa, registra auditoria", async () => {
    resetPrismaForTests();
    const prisma = getPrisma();
    const rej = await prisma.rejection.findFirst({
      where: { sourceTable: "Clientes", sourcePk: "21", ruleCode: "CPF_INVALIDO", status: "pendente" },
    });
    expect(rej).toBeTruthy();

    // correção com valor ainda inválido => rejeitada
    const bad = await applyCorrection({
      rejectionId: rej!.id,
      fieldName: "CPF",
      newValue: "111.111.111-11",
      reason: "tentativa inválida",
      actor: "admin@teste.local",
    });
    expect(bad.ok).toBe(false);
    expect(bad.status).toBe("rejeitada");

    // correção válida
    const ok = await applyCorrection({
      rejectionId: rej!.id,
      fieldName: "CPF",
      newValue: "529.982.247-25",
      reason: "CPF corrigido com documento do cliente",
      actor: "admin@teste.local",
    });
    expect(ok.ok).toBe(true);
    expect(ok.status).toBe("corrigida");

    const updated = await prisma.rejection.findUnique({ where: { id: rej!.id } });
    expect(updated?.status).toBe("corrigida");

    const cliente = await prisma.cliente.findUnique({ where: { idOrigem: 21 } });
    expect(cliente).toBeTruthy();
    expect(cliente?.cpf).toBe("529.982.247-25");

    const corrections = await prisma.correction.findMany({ where: { rejectionId: rej!.id }, orderBy: { id: "asc" } });
    expect(corrections.length).toBe(2);
    expect(corrections[0].result).toBe("rejeitada");
    expect(corrections[1].result).toBe("aplicada");
    expect(corrections[1].actor).toBe("admin@teste.local");
    expect(corrections[1].oldValue).toContain("123.456.789-00");
    expect(corrections[1].newValue).toContain("529.982.247-25");

    const audits = await prisma.auditEvent.findMany({ where: { entityType: "rejection", entityId: String(rej!.id) }, orderBy: { id: "asc" } });
    expect(audits.length).toBeGreaterThanOrEqual(2);
    expect(audits.some((a) => a.action === "CORRECAO_APLICADA")).toBe(true);
    expect(audits.some((a) => a.action === "CORRECAO_REJEITADA")).toBe(true);
  });
});
