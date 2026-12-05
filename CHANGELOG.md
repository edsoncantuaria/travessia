# Changelog

## 0.1.0 - 2026-05-12

- Leitor de Access (`.accdb`) com inspeção de tabelas/colunas.
- Plano de mapeamento editável (`mapping.yml`).
- Extração determinística para NDJSON + `manifest.json` com hashes SHA-256.
- Carga transacional por tabela, idempotente por chave de origem.
- Validações: obrigatório, CPF, CNPJ, FK, duplicado, valor negativo.
- Rejeições estruturadas com motivo e valor original.
- Verificação pós-carga: contagens, somas monetárias, totais por mês, integridade referencial e divergência de total de venda x itens.
- Correção pós-carga com auditoria somente-inserção.
- API NestJS + painel Handlebars em pt-BR.
- Testes unitários/integração (Vitest) e e2e (Playwright + axe).
- Documentação e fixture fictícia (Mercearia Horizonte).
