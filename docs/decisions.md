# Decisões e referências

| Referência | O que espelhei | Onde | Divergência |
|---|---|---|---|
| nestjs/typescript-starter | Módulos Nest com controller fino, `@Inject` explícito, scripts `build/start/start:dev/test/lint` | `src/`, `package.json` | Acrescentei `check`, `test:e2e` e `screenshots`; as regras de migração ficam em `src/migration/` fora do Nest, para rodar também pela CLI |
| Prisma (guia de migração) | Schema único e `db push` para o destino SQLite de demonstração | `prisma/` | Sem migrations versionadas: o destino de produção seria PostgreSQL e o roteiro está em `docs/MIGRATION.md` |

## Escolhas que merecem explicação

- **Alerta em vez de rejeição**: cadastro sujo de Access é regra, não exceção. Rejeitar apagaria histórico; por isso só o irrecuperável é rejeitado e o resto entra com alerta para correção.
- **Idempotência por chave de origem**: reprocessar o mesmo Access não duplica e preserva correções do usuário.
- **Landing com números da carga real**: `src/landing.ts` guarda o resultado esperado da fixture e `tests/landing-numbers.test.ts` roda uma carga de verdade e compara tabela por tabela, para o texto de venda nunca envelhecer.
- **Login sem credenciais à mostra**: usuários de demonstração ficam no código de autenticação e na documentação, nunca na tela.
- **Autenticação fixa de demonstração**: é o limite mais importante antes de produção (veja o aviso no README).
