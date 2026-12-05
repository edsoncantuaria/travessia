# Revisão

## Números reais (medidos neste ambiente)

### Testes automatizados

Comandos executados (um por vez, com `systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0`):

- `npx tsc -p tsconfig.json --noEmit`: passou.
- `npx eslint .`: passou.
- `npx vitest run`: **42 passed** (5 arquivos).
- `npx playwright test --config=e2e/playwright.config.ts e2e/panel.spec.ts`: passou (fluxo completo + responsivo 360/768/1440 claro/escuro, axe + contraste calculado).

### Tempo de extração/carga/conferência (fixture mercearia-horizonte.accdb)

Medição real (script com a mesma fixture, SQLite local, máquina do agente):

- Extração: **~81 ms** (1291 linhas, 5 tabelas).
- Carga: **~114 ms** (1291 lidas, 1290 gravadas, 1 rejeitada, 8 linhas com alerta de validação).
- Conferência (`verify`): **~45 ms**.

Observação: antes da correção a carga levava ~74 s e o verify ~23 s (upsert linha a linha). A carga agora usa lote (`createMany` + atualização só de existentes) dentro de transação por tabela, com PRAGMA WAL/synchronous=NORMAL aplicados pelo cliente SQLite. Idempotência preservada (reexecução não duplica nem sobrescreve correções do usuário).

### Resultado da carga (política correta)

- Fornecedores: 8 lidas, 8 gravadas, 0 rejeitadas, 1 alerta
- Produtos: 32 lidas, 32 gravadas, 0 rejeitadas, 4 alertas
- Clientes: 60 lidas, 60 gravadas, 0 rejeitadas, 3 alertas
- Vendas: 300 lidas, 300 gravadas, 0 rejeitadas, 0 alertas de validação (10 alertas de divergência de origem criados na conferência)
- ItensVenda: 891 lidas, 890 gravadas, 1 rejeitada, 0 alertas

**Rejeitada (1):** apenas ItensVenda IdItem=212 (IdProduto=500 inexistente na origem). FK obrigatória irrecuperável. Justificada em `docs/MIGRATION.md`.
**Alertas (18):** 8 de validação (CNPJ_INVALIDO=1, VALOR_NEGATIVO=1, OBRIGATORIO_VAZIO=2, FK_ORFA_ORIGEM=1, DATA_NULA=1, DUPLICADO=1, CPF_INVALIDO=1) + 10 de divergência de total de venda na origem (`TOTAL_DIVERGENTE`).

## Cobertura funcional verificada

- Leitura Access: 5 tabelas, tipos, Currency como string decimal, datas UTC, memo, boolean, nulos.
- Conversão de centavos sem float (18.9000 -> 1890, 0.0001 -> 0, half-up).
- Política de sujeira: qualidade de dado -> alerta e carrega; só irrecuperável rejeita.
- Cascata eliminada: produtos/clientes/vendas sujos são carregados com alerta; itens de venda dos produtos carregam normalmente.
- Carga idempotente; reprocessamento preserva correção do usuário.
- Rollback por tabela em erro inesperado (teste com linha que falha no DB).
- Verify: contagens, somas, totais por mês, integridade referencial, divergências de origem (10) separadas de pós-carga nova (0). Venda 77 tem divergência pós-carga explicada pela rejeição do item 212 (documentada).
- Correção de alerta: revalida, aplica, resolve alerta, registra trilha (quem/quando/antes/depois); rejeita correção inválida.
- Painel: pontes com selo CONFERIDO + "N alertas" separado; alertas de qualidade com filtro/correção; rejeição restante visível; textos pt-BR (sem termos de interface em inglês); linha no arquivo 1-based.
- API: login, papéis admin/leitura (leitura não corrige), paginação/filtros, auditoria somente leitura, rate limit só no login.

## Limitações honestas

- O cliente SQLite é usado via Prisma; para volumes muito maiores seria necessário COPY/bulk nativo do PostgreSQL.
- A divergência pós-carga da venda 77 é consequência esperada da rejeição do item 212 (FK irrecuperável) e está documentada.
- PostgreSQL não testado (somente roteiro).
- Sem CI/deploy/Docker executado.
- Capturas geradas pelo Playwright; inspeção visual humana fora deste ambiente não foi feita.


## Validação externa
- Rodado por revisor: vitest 42 testes, Playwright 2 testes (axe + contraste calculado, 360/768/1440, claro/escuro), typecheck e eslint limpos. O relato anterior dizia "verde (re-lido)" mas havia 2 erros de tipo e 31 erros de lint em arquivos de teste (imports sem uso, any, acesso a hbs.handlebars); corrigidos.
- Achados nas capturas e corrigidos: (1) a primeira política rejeitava linhas por qualidade de dado e as rejeições cascateavam (206 de 891 itens perdidos): agora só 1 linha é rejeitada (item do produto inexistente) e o resto vira alerta; (2) carga de ~74 s caiu para ~0,1 s com lote em transação; (3) a ponte de Vendas aparecia CONFERIDO sem mostrar os 10 alertas de total divergente (a contagem vinha só do momento da carga; agora vem dos alertas abertos) e "1 alertas" ganhou singular.
- Restam: PostgreSQL não testado; sem leitura de Access protegido por senha, macros, formulários ou anexos; capturas não cobrem a tela de detalhe de tabela e a de auditoria em todos os temas; sem deploy.
- Nota: 8,9.

## Padronização de vitrine (revisão externa, 2026-12-05)
- Landing pública em `/` (visitante sem sessão), com a "ponte" por tabela: barras que atravessam uma a uma, contadores que sobem até o valor real, selo CONFERIDO só quando a ponte termina, botão de reproduzir, movimento reduzido mostrando o estado final. Números vêm de `src/landing.ts` e são conferidos por `tests/landing-numbers.test.ts` contra uma carga real (lidas = gravadas + rejeitadas em toda tabela).
- Tela de login deixou de exibir e-mail e senha de teste; as credenciais ficam só no código de autenticação de demonstração e no teste (checado por `tests/landing-numbers.test.ts` e `e2e/landing.spec.ts`).
- Houve duas implementações concorrentes da landing (uma commitada por outra sessão, com CSS próprio): mantive a que reutiliza o layout e o tema do painel e removi o CSS e a imagem duplicados.
- Correção: o botão "Reproduzir" continuava visível com movimento reduzido porque `.btn` sobrescrevia o atributo `hidden`; corrigido e coberto por teste.
- Gates rodados: ESLint e `tsc` limpos; Vitest 45 testes; Playwright 13 testes (axe com contraste, contraste calculado nos dois temas, 360/768/1440, contadores, reduced-motion, SEO e ativos).
- Limites que continuam: autenticação é de demonstração (usuários fixos); só SQLite testado; sem Windows nem PostgreSQL; o teste de desempenho (carga em menos de 15 s) depende da máquina e falha sob swap pesado, como observado nesta sessão (carga de 16 a 27 s com 40% de espera de disco), embora passe em máquina livre.
