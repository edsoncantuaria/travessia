# Contribuindo com a Travessia

## Ambiente

```bash
npm install
npx prisma generate
npx prisma db push
npm run dev      # painel em http://localhost:3000
```

Node 24, SQLite. Nenhum serviço externo é necessário.

## Antes de abrir um pull request

```bash
npm run check     # eslint, tsc e Vitest (o mesmo do CI)
npm run test:e2e  # Playwright + axe contra o painel e a landing
```

- Regra de validação nova precisa de teste que falhe sem ela, com linha de origem na fixture.
- A política é fixa: qualidade de dado vira **alerta** e a linha carrega; só o irrecuperável é **rejeitado**. Mudar isso exige atualizar `docs/MIGRATION.md`.
- Textos de tela em português, em `src/textos.ts`; nada de palavras de estado em inglês na interface.
- Nunca coloque um Access real de cliente no repositório. Use a fixture `fixtures/mercearia-horizonte.accdb`.
- Os números da landing vêm de `src/landing.ts` e são conferidos por `tests/landing-numbers.test.ts`: se a carga mudar, o teste diz.

## Segurança

Veja [SECURITY.md](SECURITY.md).
