import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { inspectAccess } from "./access-reader.js";

export type ColumnRule =
  | { type: "required" }
  | { type: "cpf" }
  | { type: "cnpj" }
  | { type: "unique" }
  | { type: "min"; value: number }
  | { type: "fk"; targetTable: string; targetColumn: string };

export interface ColumnMapping {
  source: string;
  target: string;
  sourceType: string;
  targetType: string;
  nullable: boolean;
  rules: ColumnRule[];
  transform?: string;
  note?: string;
}

export interface TableMapping {
  sourceTable: string;
  targetTable: string;
  sourcePrimaryKey: string;
  targetPrimaryKey: string;
  loadOrder: number;
  columns: ColumnMapping[];
}

export interface MigrationPlan {
  version: 1;
  generatedAt: string;
  source: {
    fileName: string;
    sha256: string;
    fileSize: number;
  };
  options: {
    timezone: string;
    currencyScale: number; // centavos
  };
  tables: TableMapping[];
  verifyRules: Array<{ type: string; table?: string; detail: string }>;
  policies: Array<{ dirt: string; action: "rejeitar" | "carregar_com_alerta" | "reportar_divergencia"; reason: string }>;
}

export function buildDefaultPlan(filePath: string): MigrationPlan {
  const info = inspectAccess(filePath);
  const plan: MigrationPlan = {
    version: 1,
    generatedAt: new Date().toISOString(),
    source: {
      fileName: info.fileName,
      sha256: info.sha256,
      fileSize: info.fileSize,
    },
    options: {
      timezone: "America/Sao_Paulo",
      currencyScale: 100,
    },
    tables: [
      {
        sourceTable: "Fornecedores",
        targetTable: "fornecedores",
        sourcePrimaryKey: "IdFornecedor",
        targetPrimaryKey: "idOrigem",
        loadOrder: 1,
        columns: [
          { source: "IdFornecedor", target: "idOrigem", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "unique" }] },
          { source: "Nome", target: "nome", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }] },
          { source: "CNPJ", target: "cnpj", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }, { type: "cnpj" }] },
          { source: "Telefone", target: "telefone", sourceType: "text", targetType: "text", nullable: true, rules: [] },
          { source: "Cidade", target: "cidade", sourceType: "text", targetType: "text", nullable: true, rules: [] },
        ],
      },
      {
        sourceTable: "Produtos",
        targetTable: "produtos",
        sourcePrimaryKey: "IdProduto",
        targetPrimaryKey: "idOrigem",
        loadOrder: 2,
        columns: [
          { source: "IdProduto", target: "idOrigem", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "unique" }] },
          { source: "Codigo", target: "codigo", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }] },
          { source: "Descricao", target: "descricao", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }], note: "Descrição em branco é rejeitada." },
          { source: "IdFornecedor", target: "idFornecedor", sourceType: "long", targetType: "integer", nullable: true, rules: [{ type: "fk", targetTable: "Fornecedores", targetColumn: "IdFornecedor" }] },
          { source: "PrecoCusto", target: "precoCustoCents", sourceType: "currency", targetType: "integer_cents", nullable: false, rules: [{ type: "required" }], transform: "currency_to_cents" },
          { source: "PrecoVenda", target: "precoVendaCents", sourceType: "currency", targetType: "integer_cents", nullable: false, rules: [{ type: "required" }], transform: "currency_to_cents" },
          { source: "Estoque", target: "estoque", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "min", value: 0 }], note: "Estoque negativo é rejeitado." },
          { source: "Unidade", target: "unidade", sourceType: "text", targetType: "text", nullable: true, rules: [] },
          { source: "Ativo", target: "ativo", sourceType: "boolean", targetType: "boolean", nullable: false, rules: [{ type: "required" }] },
          { source: "DataCadastro", target: "dataCadastro", sourceType: "datetime", targetType: "datetime_utc", nullable: true, rules: [], note: "Data nula é aceita (campo opcional)." },
          { source: "Observacao", target: "observacao", sourceType: "memo", targetType: "text", nullable: true, rules: [] },
        ],
      },
      {
        sourceTable: "Clientes",
        targetTable: "clientes",
        sourcePrimaryKey: "IdCliente",
        targetPrimaryKey: "idOrigem",
        loadOrder: 3,
        columns: [
          { source: "IdCliente", target: "idOrigem", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "unique" }] },
          { source: "Nome", target: "nome", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }] },
          { source: "CPF", target: "cpf", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }, { type: "cpf" }, { type: "unique" }], note: "CPF inválido ou duplicado é rejeitado." },
          { source: "Telefone", target: "telefone", sourceType: "text", targetType: "text", nullable: true, rules: [] },
          { source: "Bairro", target: "bairro", sourceType: "text", targetType: "text", nullable: true, rules: [] },
          { source: "LimiteFiado", target: "limiteFiadoCents", sourceType: "currency", targetType: "integer_cents", nullable: false, rules: [{ type: "required" }], transform: "currency_to_cents" },
        ],
      },
      {
        sourceTable: "Vendas",
        targetTable: "vendas",
        sourcePrimaryKey: "IdVenda",
        targetPrimaryKey: "idOrigem",
        loadOrder: 4,
        columns: [
          { source: "IdVenda", target: "idOrigem", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "unique" }] },
          { source: "DataVenda", target: "dataVenda", sourceType: "datetime", targetType: "datetime_utc", nullable: false, rules: [{ type: "required" }] },
          { source: "IdCliente", target: "idCliente", sourceType: "long", targetType: "integer", nullable: true, rules: [{ type: "fk", targetTable: "Clientes", targetColumn: "IdCliente" }], note: "Venda de balcão pode não ter cliente identificado." },
          { source: "FormaPagamento", target: "formaPagamento", sourceType: "text", targetType: "text", nullable: false, rules: [{ type: "required" }] },
          { source: "Total", target: "totalCents", sourceType: "currency", targetType: "integer_cents", nullable: false, rules: [{ type: "required" }], transform: "currency_to_cents" },
        ],
      },
      {
        sourceTable: "ItensVenda",
        targetTable: "itens_venda",
        sourcePrimaryKey: "IdItem",
        targetPrimaryKey: "idOrigem",
        loadOrder: 5,
        columns: [
          { source: "IdItem", target: "idOrigem", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "unique" }] },
          { source: "IdVenda", target: "idVenda", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "fk", targetTable: "Vendas", targetColumn: "IdVenda" }] },
          { source: "IdProduto", target: "idProduto", sourceType: "long", targetType: "integer", nullable: false, rules: [{ type: "required" }, { type: "fk", targetTable: "Produtos", targetColumn: "IdProduto" }] },
          { source: "Quantidade", target: "quantidade", sourceType: "double", targetType: "double", nullable: false, rules: [{ type: "required" }] },
          { source: "PrecoUnit", target: "precoUnitCents", sourceType: "currency", targetType: "integer_cents", nullable: false, rules: [{ type: "required" }], transform: "currency_to_cents" },
        ],
      },
    ],
    verifyRules: [
      { type: "count", detail: "linhas lidas = gravadas + rejeitadas por tabela" },
      { type: "sum", table: "vendas", detail: "soma de Total (centavos) origem x destino" },
      { type: "sum", table: "itens_venda", detail: "soma de PrecoUnit (centavos) origem x destino" },
      { type: "monthly_total", table: "vendas", detail: "total de vendas por mês origem x destino" },
      { type: "referential_integrity", detail: "todas as FKs de destino existem" },
      { type: "sale_total_matches_items", table: "vendas", detail: "Total da venda = soma(Quantidade * PrecoUnit) dos itens; divergências são reportadas, não corrigidas em silêncio" },
    ],
    policies: [
      { dirt: "produto com estoque negativo", action: "rejeitar", reason: "Estoque negativo indica inconsistência de cadastro; a linha não entra e vai para rejeições." },
      { dirt: "produto com descrição em branco", action: "rejeitar", reason: "Descrição é obrigatória para identificação do produto." },
      { dirt: "produto com fornecedor inexistente (id 99)", action: "rejeitar", reason: "FK órfã: o fornecedor 99 não existe no cadastro." },
      { dirt: "produto com data de cadastro nula", action: "carregar_com_alerta", reason: "Data de cadastro é opcional; a linha é carregada e a ausência fica registrada." },
      { dirt: "fornecedor com CNPJ zerado", action: "rejeitar", reason: "CNPJ zerado é inválido." },
      { dirt: "cliente com CPF duplicado", action: "rejeitar", reason: "A primeira ocorrência é mantida; a ocorrência duplicada é rejeitada com motivo estruturado." },
      { dirt: "cliente com CPF inválido", action: "rejeitar", reason: "CPF com dígitos verificadores inválidos." },
      { dirt: "cliente com nome vazio", action: "rejeitar", reason: "Nome é obrigatório." },
      { dirt: "item de venda órfão (produto 500)", action: "rejeitar", reason: "FK órfã: o produto 500 não existe no cadastro." },
      { dirt: "venda com total divergente da soma dos itens", action: "reportar_divergencia", reason: "A venda é carregada (não se altera dado de origem em silêncio), mas a divergência é detectada e reportada pelo verify e no painel." },
    ],
  };
  return plan;
}

export function writePlan(plan: MigrationPlan, outPath: string): void {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, YAML.stringify(plan), "utf8");
}

export function readPlan(planPath: string): MigrationPlan {
  const raw = fs.readFileSync(planPath, "utf8");
  return YAML.parse(raw) as MigrationPlan;
}
