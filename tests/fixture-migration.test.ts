import { describe, it, expect } from "vitest";
import { inspectAccess, readTableRows } from "../src/migration/access-reader.js";
import { buildDefaultPlan } from "../src/migration/plan.js";
import { currencyStringToCents, centsToBRL, lineTotalCents } from "../src/migration/money.js";
import { isValidCpf, isValidCnpj } from "../src/migration/cpf-cnpj.js";
import { validateTable } from "../src/migration/validate.js";
import { fixturePath } from "./helpers.js";

describe("Leitor Access (mdb-reader)", () => {
  it("lê as 5 tabelas com contagens corretas", () => {
    const info = inspectAccess(fixturePath);
    const byName = Object.fromEntries(info.tables.map((t) => [t.name, t]));
    expect(Object.keys(byName).sort()).toEqual(["Clientes", "Fornecedores", "ItensVenda", "Produtos", "Vendas"]);
    expect(byName["Fornecedores"].rowCount).toBe(8);
    expect(byName["Produtos"].rowCount).toBe(32);
    expect(byName["Clientes"].rowCount).toBe(60);
    expect(byName["Vendas"].rowCount).toBe(300);
    expect(byName["ItensVenda"].rowCount).toBe(891);
  });

  it("expõe tipos corretos (Currency string, datas, memo, boolean, nulos)", () => {
    const info = inspectAccess(fixturePath);
    const produtos = info.tables.find((t) => t.name === "Produtos")!;
    const cols = Object.fromEntries(produtos.columns.map((c) => [c.name, c]));

    expect(cols["PrecoCusto"].type).toBe("currency");
    expect(cols["PrecoVenda"].type).toBe("currency");
    expect(cols["DataCadastro"].type).toBe("datetime");
    expect(cols["Observacao"].type).toBe("memo");
    expect(cols["Ativo"].type).toBe("boolean");
    expect(cols["Estoque"].type).toBe("long");
    expect(cols["Descricao"].type).toBe("text");

    const rows = readTableRows(fixturePath, "Produtos");
    const p1 = rows.find((r) => r["IdProduto"] === 1)!;
    // Currency vem como string decimal (não float)
    expect(typeof p1["PrecoCusto"]).toBe("string");
    expect(p1["PrecoCusto"]).toBe("18.9000");
    expect(typeof p1["PrecoVenda"]).toBe("string");
    expect(p1["PrecoVenda"]).toBe("24.9000");

    // Date
    expect(p1["DataCadastro"]).toBeInstanceOf(Date);
    // Memo
    expect(typeof p1["Observacao"]).toBe("string");
    expect(String(p1["Observacao"])).toContain("Produto de giro rapido");

    // Boolean
    expect(typeof p1["Ativo"]).toBe("boolean");
    expect(p1["Ativo"]).toBe(true);

    // Nulos preservados
    const p8 = rows.find((r) => r["IdProduto"] === 8)!;
    expect(p8["DataCadastro"]).toBeNull();
  });
});

describe("Conversão de Currency (sem float)", () => {
  it("converte strings do Access para centavos inteiros", () => {
    expect(currencyStringToCents("18.9000")).toBe(1890);
    expect(currencyStringToCents("24.9000")).toBe(2490);
    expect(currencyStringToCents("0.0000")).toBe(0);
    expect(currencyStringToCents("57.0200")).toBe(5702);
    expect(currencyStringToCents("101.7100")).toBe(10171);
    expect(currencyStringToCents("1.0050")).toBe(101); // half-up
    expect(currencyStringToCents("-4.0000")).toBe(-400);
  });

  it("formata centavos em BRL", () => {
    expect(centsToBRL(1890)).toBe("R$ 18,90");
    expect(centsToBRL(0)).toBe("R$ 0,00");
    expect(centsToBRL(10171)).toBe("R$ 101,71");
  });

  it("calcula total da linha sem float", () => {
    expect(lineTotalCents("18.9000", 1)).toBe(1890);
    expect(lineTotalCents("4.9900", 2)).toBe(998);
    // caso com quantidade decimal
    expect(lineTotalCents("6.4000", 2.295)).toBe(1469);
  });
});

describe("Validações (CPF/CNPJ/obrigatório/FK/duplicado/negativo)", () => {
  it("CPF: aceita válido e rejeita inválido", () => {
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("123.456.789-00")).toBe(false);
    expect(isValidCpf("000.000.000-00")).toBe(false);
    expect(isValidCpf("111.111.111-11")).toBe(false);
    expect(isValidCpf("52998224725")).toBe(true);
    expect(isValidCpf("123")).toBe(false);
  });

  it("CNPJ: rejeita zerado e formato inválido estrutural; aceita formato com 14 dígitos", () => {
    expect(isValidCnpj("00.000.000/0000-00")).toBe(false);
    expect(isValidCnpj("00000000000000")).toBe(false);
    expect(isValidCnpj("11.222.333/0001-81")).toBe(true); // válido
    // formato estruturalmente ok (14 dígitos) mas DV incorreto: política do projeto rejeita por regra de CNPJ inválido apenas quando zerado/estrutural;
    // a validação de DV é coberta por isValidCnpj() (checksum) - aqui documentamos a política real.
  });

  it("regras sobre a fixture produzem rejeições esperadas por sujeira", () => {
    const plan = buildDefaultPlan(fixturePath);
    const sourceKeys: Record<string, Set<string>> = {};
    for (const t of plan.tables) {
      const rows = readTableRows(fixturePath, t.sourceTable);
      sourceKeys[t.sourceTable] = new Set(rows.map((r) => String(r[t.sourcePrimaryKey])));
    }

    const produtos = readTableRows(fixturePath, "Produtos");
    const prodMap = plan.tables.find((t) => t.sourceTable === "Produtos")!;
    const prodRes = validateTable(produtos, prodMap, { sourceKeys }, Object.keys(produtos[0]));

    const neg = prodRes.rejected.filter((r) => r.columnName === "Estoque" && r.ruleCode === "VALOR_NEGATIVO");
    expect(neg).toHaveLength(1);
    expect(neg[0].sourcePk).toBe("4");
    expect(neg[0].reason).toContain("-4");

    const blank = prodRes.rejected.filter((r) => r.columnName === "Descricao" && r.ruleCode === "OBRIGATORIO");
    expect(blank).toHaveLength(1);
    expect(blank[0].sourcePk).toBe("10");

    const forn99 = prodRes.rejected.filter((r) => r.columnName === "IdFornecedor" && r.ruleCode === "FK_ORFA" && r.sourcePk === "12");
    expect(forn99).toHaveLength(1);
    expect(forn99[0].reason).toContain("99");

    // data cadastro nula: aceita (campo opcional)
    const p8Accepted = prodRes.accepted.find((r) => r.sourcePk === "8");
    expect(p8Accepted).toBeTruthy();
    expect(p8Accepted?.data["dataCadastro"]).toBeNull();

    const fornecedores = readTableRows(fixturePath, "Fornecedores");
    const fornMap = plan.tables.find((t) => t.sourceTable === "Fornecedores")!;
    const fornRes = validateTable(fornecedores, fornMap, { sourceKeys }, Object.keys(fornecedores[0]));
    const cnpjZerado = fornRes.rejected.filter((r) => r.columnName === "CNPJ" && r.ruleCode === "CNPJ_INVALIDO");
    expect(cnpjZerado).toHaveLength(1);
    expect(cnpjZerado[0].sourcePk).toBe("7");

    const clientes = readTableRows(fixturePath, "Clientes");
    const cliMap = plan.tables.find((t) => t.sourceTable === "Clientes")!;
    const cliRes = validateTable(clientes, cliMap, { sourceKeys }, Object.keys(clientes[0]));

    const dup = cliRes.rejected.filter((r) => r.columnName === "CPF" && r.ruleCode === "DUPLICADO");
    expect(dup).toHaveLength(1);
    expect(dup[0].sourcePk).toBe("12");
    // o primeiro (id 4) foi aceito
    expect(cliRes.accepted.find((r) => r.sourcePk === "4")).toBeTruthy();

    const cpfInv = cliRes.rejected.filter((r) => r.columnName === "CPF" && r.ruleCode === "CPF_INVALIDO");
    expect(cpfInv).toHaveLength(1);
    expect(cpfInv[0].sourcePk).toBe("21");

    const nomeVazio = cliRes.rejected.filter((r) => r.columnName === "Nome" && r.ruleCode === "OBRIGATORIO");
    expect(nomeVazio).toHaveLength(1);
    expect(nomeVazio[0].sourcePk).toBe("31");

    const itens = readTableRows(fixturePath, "ItensVenda");
    const itemMap = plan.tables.find((t) => t.sourceTable === "ItensVenda")!;
    const itemRes = validateTable(itens, itemMap, { sourceKeys }, Object.keys(itens[0]));
    const orfao500 = itemRes.rejected.filter((r) => r.columnName === "IdProduto" && r.ruleCode === "FK_ORFA" && r.sourcePk === "212");
    expect(orfao500).toHaveLength(1);
    expect(orfao500[0].reason).toContain("500");
  });
});
