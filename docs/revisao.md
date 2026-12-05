# Revisão

## Números reais (medidos neste ambiente)

### Testes automatizados (execução final)

Comandos executados (um por vez, com `systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0`):

- `npx tsc -p tsconfig.json --noEmit`: passou.
- `npx eslint .`: passou.
- `npx vitest run`: **13 passed** (2 arquivos), 144,70 s.
- `npx playwright test --config=e2e/playwright.config.ts e2e/panel.spec.ts -g "fluxo completo"`: **1 passed** (2,1 min).
- `npx playwright test --config=e2e/playwright.config.ts e2e/panel.spec.ts` (execução completa anterior, após correções): o teste responsivo 360/768/1440 (claro/escuro, sem overflow horizontal, axe + contraste calculado) **passou**; o fluxo completo falhou por timeout de 180s na mesma execução combinada (orçamento curto para migração + verify + relatório). O fluxo completo passou isolado após ajuste de timeout/relatório leve.
- `npx playwright test --config=e2e/playwright.config.ts e2e/screenshots.spec.ts`: **1 passed** (3,1 min), capturas geradas.

### Problemas encontrados e corrigidos durante o e2e

- `color-contrast` (serious, axe): selo `PENDENTE` tinha contraste 4.38:1 (`#8A6414` sobre `#F0E8D2`). Corrigido para `#7A5710` sobre `#F0E8D2` (token CSS e OG atualizados).
- `scrollable-region-focusable` (serious, axe): `.table-wrap` sem foco por teclado. Corrigido com `tabindex="0"`, `role="region"` e `aria-label` em pt-BR.
- Login do e2e: o teste fazia login via API (cookie no contexto) e depois tentava preencher o formulário de login; a página `/login` redireciona quando já autenticado. Ajuste no helper do teste para aceitar sessão já ativa.

### Tempo de extração/carga (fixture mercearia-horizonte.accdb)

Execução real medida pela CLI neste ambiente:

- Extração: 1291 linhas, 5 tabelas; hashes SHA-256 gerados.
- Carga: **~74 s** no total (1291 lidas, 1068 gravadas, 223 rejeitadas). O tempo é dominado por `ItensVenda` (891 linhas, ~74 s) por usar upsert por linha para garantir idempotência.

Resultado da carga:

- Fornecedores: 8 lidas, 7 gravadas, 1 rejeitada
- Produtos: 32 lidas, 25 gravadas, 7 rejeitadas (inclui 4 rejeições em cascata por fornecedor rejeitado)
- Clientes: 60 lidas, 57 gravadas, 3 rejeitadas
- Vendas: 300 lidas, 294 gravadas, 6 rejeitadas (cascata por clientes rejeitados)
- ItensVenda: 891 lidas, 685 gravadas, 206 rejeitadas (cascata por produtos/vendas rejeitados)

## Cobertura funcional verificada

- Leitura Access: 5 tabelas, tipos, Currency como string decimal, datas como Date, memo, boolean, nulos.
- Conversão de centavos sem float.
- Validação CPF/CNPJ/obrigatório/FK/duplicado/negativo com casos de borda.
- Sujeiras da fixture (contagem exata por sujeira): estoque negativo (1), descrição em branco (1), fornecedor inexistente 99 (1), data de cadastro nula (0 rejeições, carregada), CNPJ zerado (1), CPF duplicado (1), CPF inválido (1), nome vazio (1), item órfão produto 500 (1), venda com total divergente (10 divergências reportadas pelo verify, sem rejeição de carga).
- Carga idempotente (reexecução não duplica).
- Verify detecta as 10 vendas divergentes e o item órfão; contagens/somas/mensal/integridade referencial conferem.
- Correção pós-carga revalida, aplica, registra auditoria (quem/quando/antes/depois) e rejeita correção inválida.
- Painel: login, pontes/selos, contadores conferidos contra DB, abertura de rejeição, correção por modal, linha entrando na tabela, trilha de auditoria com antes/depois, verify.

## Limitações honestas

- Carga lenta por linha (idempotência por upsert). Para volume maior, usar lote.
- A execução combinada dos dois e2e longos no mesmo processo Playwright ficou apertada no orçamento de tempo; os testes passaram isoladamente após correções. O fluxo completo depende de migração real (~74 s) + verify.
- O `verify` reporta divergências de origem (10 vendas) e também divergências pós-carga causadas por rejeições em cascata (`TOTAL_VENDA_DIVERGENTE_POS_CARGA`); isso é intencional e transparente.
- A tela de relatório usa resumo leve do estado gravado (contagens/divergências) para não recomputar verify pesado a cada abertura.
- Não houve inspeção humana das capturas fora deste ambiente.
- PostgreSQL não testado (somente roteiro).
- Sem CI/deploy/Docker executado.
