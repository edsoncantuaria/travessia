<a id="readme-top"></a>

<p align="center"><img src="docs/screenshots/hero.png" alt="Landing da Travessia: título, pontes por tabela com contadores e selos CONFERIDO" width="780"></p>

<h1 align="center">Travessia</h1>

<p align="center">
  Migração de bancos Access (.accdb/.mdb) para um sistema web, com carga validada, rejeições explicadas e trilha de auditoria.<br>
  <a href="#início-rápido">Início rápido</a> · <a href="docs/decisions.md">Decisões</a> · <a href="docs/MIGRATION.md">Política de migração</a> · <a href="docs/revisao.md">Revisão honesta</a> · <a href="SECURITY.md">Segurança</a>
</p>

<p align="center"><a href="README.md">English</a> · <b>Português</b></p>

> [!IMPORTANT]
> Demonstração com um Access fictício de mercearia. A autenticação do painel usa usuários fixos de demonstração (definidos em `src/auth/auth.service.ts`); troque por um provedor real antes de qualquer uso com dados de cliente. Nunca coloque um Access real no repositório.

<p align="center"><img src="docs/assets/preview.gif" alt="As cinco pontes atravessando uma a uma, contadores subindo e selos CONFERIDO aparecendo" width="780"></p>

## O que é

Uma ferramenta de migração para o caso típico de pequena empresa: um Access com cadastros e vendas que precisa virar sistema web sem perder rastro. Ela inspeciona, extrai com hash, valida, carrega e confere, e mostra tabela por tabela o que foi lido, gravado e rejeitado.

## O que não é

- Não promete migração sem perda de qualquer Access do mundo.
- Não lê macros VBA, formulários, relatórios, consultas salvas, anexos binários nem bancos com senha ou criptografados.
- Não está testada com PostgreSQL: o destino testado aqui é SQLite. Roteiro em [docs/MIGRATION.md](docs/MIGRATION.md).

## Início rápido

```bash
npm install
npx prisma generate
npx prisma db push
npx tsx src/cli.ts extract fixtures/mercearia-horizonte.accdb --out data/extract
npx tsx src/cli.ts load data/extract
npx tsx src/cli.ts verify data/extract
npm run dev                      # painel e landing em http://localhost:3070
```

Saída esperada de `load` na fixture (conferida por `tests/landing-numbers.test.ts`):

| Tabela | Lidas | Gravadas | Rejeitadas | Alertas |
|---|---:|---:|---:|---:|
| Fornecedores | 8 | 8 | 0 | 1 |
| Produtos | 32 | 32 | 0 | 4 |
| Clientes | 60 | 60 | 0 | 3 |
| Vendas | 300 | 300 | 0 | 0 |
| ItensVenda | 891 | 890 | 1 | 0 |
| **Total** | **1291** | **1290** | **1** | **8** |

A única rejeição é o item de venda 212, que aponta para o produto 500, inexistente na origem. A conferência (`verify`) acusa mais 10 divergências de origem nos totais de venda, que ficam como alertas e não alteram a carga. Detalhes em [docs/MIGRATION.md](docs/MIGRATION.md).

## Como funciona

1. **Extrair**: cada tabela vira NDJSON com `manifest.json` e SHA-256; o mesmo Access gera sempre os mesmos hashes.
2. **Validar**: obrigatório, CPF, CNPJ, chave estrangeira, duplicidade e valor negativo, uma regra por coluna do plano `mapping.yml` (editável).
3. **Carregar**: em transação por tabela, idempotente por chave de origem.
4. **Conferir**: contagens, somas em reais, totais por mês, integridade referencial e total de cada venda recalculado dos itens.

**Política de sujeira**: qualidade de dado vira alerta e a linha carrega; só o irrecuperável (chave ausente ou duplicada, tipo impossível, chave estrangeira obrigatória inexistente) é rejeitado, com motivo e valor original. Correções no painel revalidam pelas mesmas regras e deixam trilha (quem, quando, antes, depois); reprocessar preserva as correções.

## O que valida

- **Carga real**: lidas = gravadas + rejeitadas em toda tabela, e os números da landing batem com uma carga de verdade (`tests/landing-numbers.test.ts`).
- **Regras de dado**: CPF, CNPJ, FK, duplicidade, obrigatório e valores monetários, com linhas da fixture que falham de propósito.
- **Idempotência e correção**: rodar a carga duas vezes não duplica; correção preserva o histórico.
- **API e política**: perfis admin e leitura, e telas sem palavras de estado em inglês.
- **Interface**: axe com `color-contrast` ligado, contraste calculado de botões e links nos temas claro e escuro, sem rolagem horizontal em 360, 768 e 1440 pixels, movimento reduzido respeitado.
- **Landing**: contadores que chegam ao valor real, selo só depois da ponte terminar, botão de reproduzir, login sem credenciais à mostra.

## Como testar

```bash
npm run check         # ESLint, tsc e Vitest (45 testes; o mesmo comando do CI)
npm run test:e2e      # Playwright + axe contra o painel e a landing (13 testes)
npm run screenshots   # regenera docs/screenshots, o og.png e o preview.gif
```

## Stack

Node 24, TypeScript, NestJS 11, Prisma com SQLite, Handlebars, `mdb-reader`, Vitest, Playwright e axe-core.

## Documentação

[Decisões](docs/decisions.md) · [Política de migração](docs/MIGRATION.md) · [Revisão honesta](docs/revisao.md) · [Especificação](docs/ESPECIFICACAO.md) · [Contribuindo](CONTRIBUTING.md) · [Segurança](SECURITY.md) · [Aviso legal](LEGAL.md)

## Licença

MIT. Veja [LICENSE](LICENSE).
