import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import hbs from "hbs";
import { buildDefaultPlan } from "../src/migration/plan.js";
import { validateTable } from "../src/migration/validate.js";
import { readTableRows } from "../src/migration/access-reader.js";
import { currencyStringToCents, lineTotalCents } from "../src/migration/money.js";
import { isValidCpf, isValidCnpj } from "../src/migration/cpf-cnpj.js";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract } from "../src/migration/load.js";
import { applyAlertCorrection } from "../src/migration/correct.js";
import { getPrisma, disconnectPrisma, resetPrismaForTests } from "../src/migration/db.js";
import { fixturePath, makeTempDir, projectRoot } from "./helpers.js";
import { textos } from "../src/textos.js";

function sourceKeys() {
  const plan = buildDefaultPlan(fixturePath);
  const keys: Record<string, Set<string>> = {};
  for (const t of plan.tables) {
    const rows = readTableRows(fixturePath, t.sourceTable);
    keys[t.sourceTable] = new Set(rows.map((r) => String(r[t.sourcePrimaryKey])));
  }
  return { plan, keys };
}

describe("Regras de validação (casos de borda)", () => {
  it("CPF com máscara, sem máscara e inválido", () => {
    expect(isValidCpf("529.982.247-25")).toBe(true);
    expect(isValidCpf("52998224725")).toBe(true);
    expect(isValidCpf("529.982.247-24")).toBe(false);
  });

  it("CPF com todos dígitos iguais é inválido", () => {
    expect(isValidCpf("000.000.000-00")).toBe(false);
    expect(isValidCpf("11111111111")).toBe(false);
    expect(isValidCpf("999.999.999-99")).toBe(false);
  });

  it("CNPJ zerado é inválido e CNPJ válido passa", () => {
    expect(isValidCnpj("00.000.000/0000-00")).toBe(false);
    expect(isValidCnpj("00000000000000")).toBe(false);
    expect(isValidCnpj("11.222.333/0001-81")).toBe(true);
  });

  it("FK obrigatória inexistente na origem rejeita a linha (irrecuperável)", () => {
    const { plan, keys } = sourceKeys();
    const itemMap = plan.tables.find((t) => t.sourceTable === "ItensVenda")!;
    const rows = [{
      IdItem: 99999, IdVenda: 1, IdProduto: 500, Quantidade: 1, PrecoUnit: "1.0000",
    }];
    const res = validateTable(rows, itemMap, { sourceKeys: keys }, Object.keys(rows[0]));
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].ruleCode).toBe("FK_ORFA_ORIGEM");
    expect(res.accepted).toHaveLength(0);
  });

  it("FK opcional inexistente na origem vira alerta e nulifica", () => {
    const { plan, keys } = sourceKeys();
    const prodMap = plan.tables.find((t) => t.sourceTable === "Produtos")!;
    const rows = [{
      IdProduto: 9001, Codigo: "X1", Descricao: "Teste", IdFornecedor: 9999,
      PrecoCusto: "1.0000", PrecoVenda: "2.0000", Estoque: 1, Unidade: "un",
      Ativo: true, DataCadastro: new Date("2026-01-01T00:00:00Z"), Observacao: null,
    }];
    const res = validateTable(rows, prodMap, { sourceKeys: keys }, Object.keys(rows[0]));
    expect(res.rejected).toHaveLength(0);
    expect(res.accepted).toHaveLength(1);
    expect(res.accepted[0].data["idFornecedor"]).toBeNull();
    expect(res.alerts.some((a) => a.code === "FK_ORFA_ORIGEM" && a.columnName === "IdFornecedor")).toBe(true);
  });

  it("duplicado não-PK gera alerta e carrega (não rejeita)", () => {
    const { plan, keys } = sourceKeys();
    const cliMap = plan.tables.find((t) => t.sourceTable === "Clientes")!;
    const rows = [
      { IdCliente: 9001, Nome: "A", CPF: "529.982.247-25", Telefone: null, Bairro: null, LimiteFiado: "0.0000" },
      { IdCliente: 9002, Nome: "B", CPF: "529.982.247-25", Telefone: null, Bairro: null, LimiteFiado: "0.0000" },
    ];
    const res = validateTable(rows, cliMap, { sourceKeys: keys }, Object.keys(rows[0]));
    expect(res.rejected).toHaveLength(0);
    expect(res.accepted).toHaveLength(2);
    expect(res.alerts.filter((a) => a.code === "DUPLICADO")).toHaveLength(1);
  });

  it("PK duplicada rejeita a segunda linha", () => {
    const { plan, keys } = sourceKeys();
    const cliMap = plan.tables.find((t) => t.sourceTable === "Clientes")!;
    const rows = [
      { IdCliente: 9001, Nome: "A", CPF: "529.982.247-25", Telefone: null, Bairro: null, LimiteFiado: "0.0000" },
      { IdCliente: 9001, Nome: "B", CPF: "390.533.447-05", Telefone: null, Bairro: null, LimiteFiado: "0.0000" },
    ];
    const res = validateTable(rows, cliMap, { sourceKeys: keys }, Object.keys(rows[0]));
    expect(res.accepted).toHaveLength(1);
    expect(res.rejected.some((r) => r.ruleCode === "PK_DUPLICADA")).toBe(true);
  });

  it("obrigatório vazio não-PK vira alerta e carrega", () => {
    const { plan, keys } = sourceKeys();
    const prodMap = plan.tables.find((t) => t.sourceTable === "Produtos")!;
    const rows = [{
      IdProduto: 9002, Codigo: "X2", Descricao: "", IdFornecedor: null,
      PrecoCusto: "1.0000", PrecoVenda: "2.0000", Estoque: 0, Unidade: "un",
      Ativo: true, DataCadastro: new Date("2026-01-01T00:00:00Z"), Observacao: null,
    }];
    const res = validateTable(rows, prodMap, { sourceKeys: keys }, Object.keys(rows[0]));
    expect(res.rejected).toHaveLength(0);
    expect(res.accepted).toHaveLength(1);
    expect(res.alerts.some((a) => a.code === "OBRIGATORIO_VAZIO" && a.columnName === "Descricao")).toBe(true);
  });
});

describe("Moeda e datas (determinismo)", () => {
  it("18.9000 -> 1890 centavos (sem float)", () => {
    expect(currencyStringToCents("18.9000")).toBe(1890);
  });

  it("0.0001 -> 0 centavos (arredondamento half-up documentado)", () => {
    expect(currencyStringToCents("0.0001")).toBe(0);
    expect(currencyStringToCents("0.0050")).toBe(1);
  });

  it("total de linha com quantidade decimal é determinístico", () => {
    expect(lineTotalCents("6.4000", 2.295)).toBe(1469);
    expect(lineTotalCents("6.4000", 2.295)).toBe(1469);
  });

  it("datas ISO preservam UTC na extração", () => {
    const rows = readTableRows(fixturePath, "Produtos");
    const p1 = rows.find((r) => r["IdProduto"] === 1)!;
    const dt = p1["DataCadastro"] as Date;
    expect(dt).toBeInstanceOf(Date);
    expect(dt.toISOString()).toMatch(/Z$/);
    // determinístico: mesma leitura produz mesmo instante
    const rows2 = readTableRows(fixturePath, "Produtos");
    const dt2 = rows2.find((r) => r["IdProduto"] === 1)!["DataCadastro"] as Date;
    expect(dt2.toISOString()).toBe(dt.toISOString());
  });
});
