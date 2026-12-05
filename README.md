# Travessia

Migração de bancos Microsoft Access (`.accdb`/`.mdb`) para um sistema web, com extração determinística, carga validada, alertas de qualidade, rejeições explicadas, conferência de totais e trilha de auditoria.

Projeto de demonstração para migração típica de PME no Brasil (PT-BR). Não promete migração "zero perda" de qualquer Access do mundo.

## O que entrega

- `travessia inspect/plan/extract/load/verify`: inspeção, mapeamento editável, extração para NDJSON + `manifest.json` (SHA-256), carga idempotente e conferência.
- Política de sujeira: **qualidade de dado vira alerta e a linha é carregada**; **só o irrecuperável é rejeitado** (PK ausente/duplicada, tipo impossível, FK obrigatória inexistente na origem).
- Painel web: pontes por tabela (lidas/gravadas/rejeitadas), selo CONFERIDO com contagem de alertas separada, alertas de qualidade com correção, rejeições, trilha de auditoria e relatório imprimível.
- Correção com revalidação pelas mesmas regras e trilha (quem/quando/antes/depois). Reprocessamento preserva correções do usuário.

## Números reais (fixture `fixtures/mercearia-horizonte.accdb`)

Medição neste ambiente:

| Etapa | Tempo | Resultado |
|---|---:|---|
| Extração | ~81 ms | 1291 linhas, 5 tabelas, hashes SHA-256 |
| Carga | ~114 ms | 1291 lidas, 1290 gravadas, 1 rejeitada, 8 alertas de validação |
| Conferência | ~45 ms | contagens/somas/meses/ integridade OK; 10 divergências de origem (alertas); 0 divergência nova pós-carga |

Por tabela:

| Tabela | Lidas | Gravadas | Rejeitadas | Alertas |
|---|---:|---:|---:|---:|
| Fornecedores | 8 | 8 | 0 | 1 |
| Produtos | 32 | 32 | 0 | 4 |
| Clientes | 60 | 60 | 0 | 3 |
| Vendas | 300 | 300 | 0 | 10 (divergência de origem) |
| ItensVenda | 891 | 890 | 1 | 0 |

Rejeição (1): `ItensVenda` IdItem=212, `IdProduto=500` inexistente na origem (FK obrigatória irrecuperável). Justificativa e tabela completa de sujeiras em [`docs/MIGRATION.md`](docs/MIGRATION.md).

## Como rodar

```bash
npm install
npx prisma generate
npx prisma db push

# CLI
npx tsx src/cli.ts inspect fixtures/mercearia-horizonte.accdb
npx tsx src/cli.ts plan fixtures/mercearia-horizonte.accdb --out data/mapping.yml
npx tsx src/cli.ts extract fixtures/mercearia-horizonte.accdb --out data/extract --plan data/mapping.yml
npx tsx src/cli.ts load data/extract
npx tsx src/cli.ts verify data/extract

# Painel (admin: admin@travessia.local / travessia123)
npm run dev
```

## Qualidade

```bash
npm run typecheck
npm run lint
npm test
npx playwright test --config=e2e/playwright.config.ts
```

Testes: 42 (Vitest) + Playwright (fluxo completo, responsivo 360/768/1440 claro/escuro, axe e contraste calculado).

## Limitações honestas

- Não cobre macros VBA, formulários, relatórios, consultas salvas, anexos binários e bancos protegidos por senha/criptografados.
- Access com formato muito antigo ou corrompido pode falhar.
- A divergência pós-carga da venda 77 é consequência esperada da rejeição do item 212 (documentada).
- **PostgreSQL é destino pretendido em produção, mas este repositório só testa SQLite.** Roteiro em [`docs/MIGRATION.md`](docs/MIGRATION.md).

## Documentação

- [`docs/ESPECIFICACAO.md`](docs/ESPECIFICACAO.md)
- [`docs/MIGRATION.md`](docs/MIGRATION.md)
- [`docs/revisao.md`](docs/revisao.md)
- [`design/design-system.md`](design/design-system.md)
- [`SECURITY.md`](SECURITY.md)
- [`LEGAL.md`](LEGAL.md)

## Licença

MIT — ver [`LICENSE`](LICENSE).
