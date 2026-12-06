<a id="readme-top"></a>

<p align="center"><img src="docs/screenshots/hero.png" alt="Travessia landing: headline, per-table bridges with counters and CONFERIDO seals" width="780"></p>

<h1 align="center">Travessia</h1>

<p align="center">
  Microsoft Access (.accdb/.mdb) to web-system migration with validated loads, explained rejections and an audit trail.<br>
  <a href="#quickstart">Quickstart</a> · <a href="docs/decisions.md">Decisions</a> · <a href="docs/MIGRATION.md">Migration policy (pt-BR)</a> · <a href="SECURITY.md">Security</a>
</p>

<p align="center"><b>English</b> · <a href="README.pt-BR.md">Português</a></p>

> [!IMPORTANT]
> Brazilian-Portuguese product demo on a fictional grocery-store Access file. The panel uses fixed demo users; swap in a real identity provider before touching customer data. The full README is in [Portuguese](README.pt-BR.md).

## What it is

A migration tool for the typical small-business case: an Access file with customers and sales that must become a web system without losing traceability. It inspects, extracts with SHA-256 hashes, validates, loads and verifies, then shows per table what was read, written and rejected.

## What it is not

- Not a promise of lossless migration for any Access file.
- No macros, forms, reports, saved queries, attachments or password-protected files.
- Not tested against PostgreSQL: SQLite is the tested target.

## Quickstart

```bash
npm install && npx prisma generate && npx prisma db push
npx tsx src/cli.ts extract fixtures/mercearia-horizonte.accdb --out data/extract
npx tsx src/cli.ts load data/extract
npm run dev        # http://localhost:3070
```

Expected output on the fixture: 1291 rows read, 1290 loaded, 1 rejected (a sale item pointing at a product that does not exist), 8 quality alerts.

## Run as a demo (Docker)

Production image, port 3000, SQLite in a volume at `/data`:

```sh
docker build -t edsondev-demo-travessia .
docker run -d --name edsondev-demo-travessia -p 3000:3000 \
  -e TRUST_PROXY=1 -e DEMO_RESET_HOURS=6 -m 192m -v travessia_data:/data edsondev-demo-travessia
```

On the first boot the entrypoint generates a random session secret persisted in the volume
(`/data/session_secret.txt`, never committed), creates the SQLite schema (SQL generated at build time with
`prisma migrate diff`) and loads the repository fixture `fixtures/mercearia-horizonte.accdb` through the same CLI
path (`extract` + `load`). Every `DEMO_RESET_HOURS` hours (default 6; `0` disables it) the server stops, the database
is rebuilt from the fixture and the server starts again; the container stays up. Demo users are the fixed ones in
`src/auth/auth.service.ts`. `TRUST_PROXY=1` makes the login rate limit use the client IP behind a reverse proxy.
Health check: `GET /health`.

## What it validates

- Real load: read = loaded + rejected for every table, and the landing numbers match a real load (`tests/landing-numbers.test.ts`).
- Data rules: CPF, CNPJ, foreign keys, duplicates, required fields and money values, using fixture rows that fail on purpose.
- Idempotency: loading twice does not duplicate; corrections keep their history.
- UI: axe with `color-contrast` on, computed contrast for buttons and links in light and dark, no horizontal scroll at 360/768/1440, reduced motion honored.

## How to test

```bash
npm run check       # ESLint, tsc and Vitest (same as CI)
npm run test:e2e    # Playwright + axe against the panel and the landing page
```

## License

MIT. See [LICENSE](LICENSE).
