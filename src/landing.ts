import path from "node:path";
import { inspectAccess } from "./migration/access-reader.js";

/**
 * Números da carga da fixture mostrados na landing. As linhas lidas vêm do Access em tempo de execução;
 * gravadas, rejeitadas e alertas são conferidos por tests/landing-numbers.test.ts contra uma carga real,
 * para que a landing nunca envelheça em silêncio.
 */
export const RESULTADO_FIXTURE: Record<string, { gravadas: number; rejeitadas: number; alertas: number }> = {
  Fornecedores: { gravadas: 8, rejeitadas: 0, alertas: 1 },
  Produtos: { gravadas: 32, rejeitadas: 0, alertas: 4 },
  Clientes: { gravadas: 60, rejeitadas: 0, alertas: 3 },
  Vendas: { gravadas: 300, rejeitadas: 0, alertas: 0 },
  ItensVenda: { gravadas: 890, rejeitadas: 1, alertas: 0 },
};

export interface PonteResumo {
  tabela: string;
  lidas: number;
  gravadas: number;
  rejeitadas: number;
  alertas: number;
}

let cache: PonteResumo[] | null = null;

export function resumoDaFixture(fixture = path.resolve("fixtures", "mercearia-horizonte.accdb")): PonteResumo[] {
  if (cache) return cache;
  const info = inspectAccess(fixture);
  cache = Object.keys(RESULTADO_FIXTURE).map((tabela) => {
    const lidas = info.tables.find((t) => t.name === tabela)?.rowCount ?? 0;
    return { tabela, lidas, ...RESULTADO_FIXTURE[tabela]! };
  });
  return cache;
}
