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

  it("arredondamento determinístico: meio centavo sobe (half-up) e valor minúsculo", () => {
    expect(currencyStringToCents("0.0001")).toBe(0);
    expect(currencyStringToCents("0.0050")).toBe(1);
    expect(currencyStringToCents("0.0049")).toBe(0);
    expect(currencyStringToCents("1.9940")).toBe(199);
    expect(currencyStringToCents("1.9950")).toBe(200);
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
  });

  it("política de sujeira: qualidade vira alerta e só FK irrecuperável vira rejeição", () => {
    const plan = buildDefaultPlan(fixturePath);
    const sourceKeys: Record<string, Set<string>> = {};
    for (const t of plan.tables) {
      const rows = readTableRows(fixturePath, t.sourceTable);
      sourceKeys[t.sourceTable] = new Set(rows.map((r) => String(r[t.sourcePrimaryKey])));
    }

    const produtos = readTableRows(fixturePath, "Produtos");
    const prodMap = plan.tables.find((t) => t.sourceTable === "Produtos")!;
    const prodRes = validateTable(produtos, prodMap, { sourceKeys }, Object.keys(produtos[0]));

    // Qualidade de dado => carregado com alerta (não rejeitado)
    expect(prodRes.rejected).toHaveLength(0);
    expect(prodRes.accepted).toHaveLength(32);

    const neg = prodRes.alerts.filter((a) => a.columnName === "Estoque" && a.code === "VALOR_NEGATIVO");
    expect(neg).toHaveLength(1);
    expect(neg[0].sourcePk).toBe("4");
    expect(neg[0].message).toContain("-4");
    // linha foi carregada (com o valor original) para correção
    expect(prodRes.accepted.find((r) => r.sourcePk === "4")?.data["estoque"]).toBe(-4);

    const blank = prodRes.alerts.filter((a) => a.columnName === "Descricao" && a.code === "OBRIGATORIO_VAZIO");
    expect(blank).toHaveLength(1);
    expect(blank[0].sourcePk).toBe("10");
    expect(prodRes.accepted.find((r) => r.sourcePk === "10")?.data["descricao"]).toBe("");

    const forn99 = prodRes.alerts.filter((a) => a.columnName === "IdFornecedor" && a.code === "FK_ORFA_ORIGEM" && a.sourcePk === "12");
    expect(forn99).toHaveLength(1);
    expect(forn99[0].message).toContain("99");
    // FK irrecuperável como referência, mas coluna é nulável: carrega sem referência
    expect(prodRes.accepted.find((r) => r.sourcePk === "12")?.data["idFornecedor"]).toBeNull();

    // data cadastro nula: carregada com alerta informativo
    const p8 = prodRes.accepted.find((r) => r.sourcePk === "8");
    expect(p8).toBeTruthy();
    expect(p8?.data["dataCadastro"]).toBeNull();
    const dataNula = prodRes.alerts.filter((a) => a.sourcePk === "8" && a.code === "DATA_NULA");
    expect(dataNula).toHaveLength(1);

    const fornecedores = readTableRows(fixturePath, "Fornecedores");
    const fornMap = plan.tables.find((t) => t.sourceTable === "Fornecedores")!;
    const fornRes = validateTable(fornecedores, fornMap, { sourceKeys }, Object.keys(fornecedores[0]));
    expect(fornRes.rejected).toHaveLength(0);
    expect(fornRes.accepted).toHaveLength(8);
    const cnpjZerado = fornRes.alerts.filter((a) => a.columnName === "CNPJ" && a.code === "CNPJ_INVALIDO");
    expect(cnpjZerado).toHaveLength(1);
    expect(cnpjZerado[0].sourcePk).toBe("7");
    expect(cnpjZerado[0].message).toContain("00.000.000/0000-00");

    const clientes = readTableRows(fixturePath, "Clientes");
    const cliMap = plan.tables.find((t) => t.sourceTable === "Clientes")!;
    const cliRes = validateTable(clientes, cliMap, { sourceKeys }, Object.keys(clientes[0]));
    expect(cliRes.rejected).toHaveLength(0);
    expect(cliRes.accepted).toHaveLength(60);

    const dup = cliRes.alerts.filter((a) => a.columnName === "CPF" && a.code === "DUPLICADO");
    expect(dup).toHaveLength(1);
    expect(dup[0].sourcePk).toBe("12");
    // duplicado foi carregado (alerta), e o primeiro também
    expect(cliRes.accepted.find((r) => r.sourcePk === "4")).toBeTruthy();
    expect(cliRes.accepted.find((r) => r.sourcePk === "12")).toBeTruthy();

    const cpfInv = cliRes.alerts.filter((a) => a.columnName === "CPF" && a.code === "CPF_INVALIDO");
    expect(cpfInv).toHaveLength(1);
    expect(cpfInv[0].sourcePk).toBe("21");
    expect(cliRes.accepted.find((r) => r.sourcePk === "21")).toBeTruthy();

    const nomeVazio = cliRes.alerts.filter((a) => a.columnName === "Nome" && a.code === "OBRIGATORIO_VAZIO");
    expect(nomeVazio).toHaveLength(1);
    expect(nomeVazio[0].sourcePk).toBe("31");
    expect(cliRes.accepted.find((r) => r.sourcePk === "31")).toBeTruthy();

    // Item órfão: FK obrigatória (IdProduto não nulável) apontando para registro inexistente na origem => REJEIÇÃO
    const itens = readTableRows(fixturePath, "ItensVenda");
    const itemMap = plan.tables.find((t) => t.sourceTable === "ItensVenda")!;
    const itemRes = validateTable(itens, itemMap, { sourceKeys }, Object.keys(itens[0]));
    const orfao500 = itemRes.rejected.filter((r) => r.columnName === "IdProduto" && r.ruleCode === "FK_ORFA_ORIGEM" && r.sourcePk === "212");
    expect(orfao500).toHaveLength(1);
    expect(orfao500[0].reason).toContain("500");
    expect(itemRes.rejected).toHaveLength(1);
    expect(itemRes.accepted).toHaveLength(890);
  });
});
