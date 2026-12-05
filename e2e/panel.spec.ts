import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const shotsDir = path.join(root, "docs", "screenshots");
const fixturePath = path.join(root, "fixtures", "mercearia-horizonte.accdb");

async function ensureShots() { fs.mkdirSync(shotsDir, { recursive: true }); }

async function shot(page: Page, name: string) {
  await ensureShots();
  await page.screenshot({ path: path.join(shotsDir, name), fullPage: true });
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const el = document.documentElement;
    return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, diff: el.scrollWidth - el.clientWidth };
  });
  expect(overflow.diff, `overflow horizontal em ${label}: ${JSON.stringify(overflow)}`).toBeLessThanOrEqual(2);
}

async function runAxe(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `Axe ${label}: ${JSON.stringify(serious.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })))}`).toEqual([]);
}

async function assertContrast(page: Page, label: string) {
  const failures = await page.evaluate(() => {
    function parse(s: string): { r: number; g: number; b: number; a: number } | null {
      const m = s.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(",").map((x) => x.trim());
      if (p.length < 3) return null;
      const r = Number.parseFloat(p[0]); const g = Number.parseFloat(p[1]); const b = Number.parseFloat(p[2]);
      const a = p.length >= 4 ? Number.parseFloat(p[3]) : 1;
      if ([r, g, b, a].some((n) => Number.isNaN(n))) return null;
      return { r, g, b, a };
    }
    function srgbToLin(c: number) { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }
    function lum(c: {r:number;g:number;b:number}) { return 0.2126 * srgbToLin(c.r) + 0.7152 * srgbToLin(c.g) + 0.0722 * srgbToLin(c.b); }
    function ratio(fg:{r:number;g:number;b:number}, bg:{r:number;g:number;b:number}) { const L1 = lum(fg); const L2 = lum(bg); const hi = Math.max(L1,L2); const lo = Math.min(L1,L2); return (hi + 0.05) / (lo + 0.05); }
    function composite(fg:{r:number;g:number;b:number;a:number}, bg:{r:number;g:number;b:number;a:number}) {
      const a = fg.a + bg.a * (1 - fg.a);
      if (a <= 0) return {r:255,g:255,b:255,a:1};
      return { r: (fg.r*fg.a + bg.r*bg.a*(1-fg.a))/a, g: (fg.g*fg.a + bg.g*bg.a*(1-fg.a))/a, b: (fg.b*fg.a + bg.b*bg.a*(1-fg.a))/a, a };
    }
    function effectiveBg(el: Element): {r:number;g:number;b:number;a:number} {
      let cur: Element | null = el;
      let bg = {r:255,g:255,b:255,a:1};
      const chain: Element[] = [];
      while (cur) { chain.push(cur); cur = cur.parentElement; }
      chain.reverse();
      for (const node of chain) {
        const s = getComputedStyle(node);
        const c = parse(s.backgroundColor);
        if (c) bg = composite(c, bg);
      }
      return bg;
    }
    function isVisible(el: Element): boolean {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
      const r = (el as HTMLElement).getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      return true;
    }
    function visibleText(el: Element): string {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value || el.placeholder || "";
      return (el.textContent || "").trim();
    }

    const selectors = "button, a, input, select, textarea, .seal, [role='button']";
    const bad: Array<{text:string; ratio:number; color:string; bg:string; selector:string}> = [];
    for (const el of Array.from(document.querySelectorAll(selectors))) {
      if (!isVisible(el)) continue;
      const text = visibleText(el).replace(/\s+/g, " ").trim().slice(0, 60);
      if (!text && !(el instanceof HTMLInputElement)) continue;
      const style = getComputedStyle(el);
      const fg = parse(style.color);
      if (!fg) continue;
      const bg = effectiveBg(el);
      if (fg.a < 0.1) continue;
      const fgComp = composite(fg, bg);
      const r = ratio(fgComp, bg);
      if (r < 4.5) {
        const cls = (el.getAttribute("class") || "").trim().split(/\s+/).slice(0,3).join(".");
        bad.push({ text: text || (el as HTMLInputElement).placeholder || el.tagName.toLowerCase(), ratio: Math.round(r * 100) / 100, color: style.color, bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`, selector: `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}` });
      }
    }
    return bad;
  });
  expect(failures, `Contraste insuficiente em ${label}: ${JSON.stringify(failures, null, 2)}`).toEqual([]);
}

async function login(page: Page) {
  await page.goto("/login");
  if (page.url().endsWith("/")) {
    await expect(page.getByRole("heading", { name: "Resumo da migração" })).toBeVisible({ timeout: 15_000 });
    return;
  }
  await page.getByLabel("E-mail").fill("admin@travessia.local");
  await page.getByLabel("Senha").fill("travessia123");
  await page.getByRole("button", { name: "Entrar no painel" }).click();
  await expect(page.getByRole("heading", { name: "Resumo da migração" })).toBeVisible({ timeout: 15_000 });
}

async function migrateViaApi(page: Page, baseURL: string) {
  const loginRes = await page.request.post(`${baseURL}/api/auth/login`, { data: { email: "admin@travessia.local", password: "travessia123" } });
  expect(loginRes.ok(), "login API deve funcionar").toBeTruthy();
  const migRes = await page.request.post(`${baseURL}/api/migrations`, { data: { sourcePath: fixturePath } });
  expect(migRes.ok(), `migração via API deve funcionar: ${migRes.status()}`).toBeTruthy();
  const json = await migRes.json();
  return json as { summary: { migrationRunId: string; totalRead: number; totalLoaded: number; totalRejected: number }; report: { ok: boolean; divergences: Array<{ sourcePk: string }> } };
}

test("fluxo completo: migrar, conferir pontes/alertas, corrigir alerta, ver trilha e conferir", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  await ensureShots();

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "pt-BR" });
  const page = await context.newPage();

  // migra via API
  const mig = await migrateViaApi(page, baseURL!);
  expect(mig.summary.totalRead).toBe(1291);
  expect(mig.summary.totalLoaded).toBe(1290);
  expect(mig.summary.totalRejected).toBe(1);

  // login no painel
  await login(page);
  await expect(page.getByTestId("total-read")).toHaveText("1291");
  await expect(page.getByTestId("total-loaded")).toHaveText("1290");
  await expect(page.getByTestId("total-rejected")).toHaveText("1");
  await expect(page.getByTestId("bridge-Clientes")).toBeVisible();

  // pontes conferem contadores (sujeiras viram alertas, não rejeições em cascata)
  await expect(page.getByTestId("lidas-Clientes")).toHaveText("60");
  await expect(page.getByTestId("gravadas-Clientes")).toHaveText("60");
  await expect(page.getByTestId("rejeitadas-Clientes")).toHaveText("0");
  await expect(page.getByTestId("lidas-Fornecedores")).toHaveText("8");
  await expect(page.getByTestId("gravadas-Fornecedores")).toHaveText("8");
  await expect(page.getByTestId("rejeitadas-Fornecedores")).toHaveText("0");
  await expect(page.getByTestId("lidas-Produtos")).toHaveText("32");
  await expect(page.getByTestId("gravadas-Produtos")).toHaveText("32");
  await expect(page.getByTestId("rejeitadas-Produtos")).toHaveText("0");
  await expect(page.getByTestId("lidas-Vendas")).toHaveText("300");
  await expect(page.getByTestId("gravadas-Vendas")).toHaveText("300");
  await expect(page.getByTestId("rejeitadas-Vendas")).toHaveText("0");
  await expect(page.getByTestId("lidas-ItensVenda")).toHaveText("891");
  await expect(page.getByTestId("gravadas-ItensVenda")).toHaveText("890");
  await expect(page.getByTestId("rejeitadas-ItensVenda")).toHaveText("1");

  // selos CONFERIDO aparecem mesmo com alertas abertos
  await expect(page.getByTestId("selo-Clientes")).toHaveText("CONFERIDO");
  await expect(page.getByTestId("selo-Fornecedores")).toHaveText("CONFERIDO");
  await expect(page.getByTestId("selo-Produtos")).toHaveText("CONFERIDO");
  await expect(page.getByTestId("selo-Vendas")).toHaveText("CONFERIDO");

  await shot(page, "painel-resumo-1440-claro.png");
  await runAxe(page, "resumo 1440 claro");
  await assertContrast(page, "resumo 1440 claro");
  await expectNoHorizontalOverflow(page, "resumo 1440 claro");

  // abre rejeições - só o item órfão real
  await page.goto(`/migrations/${mig.summary.migrationRunId}/rejections`);
  await expect(page.getByRole("heading", { name: "Rejeições" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "500", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "IdProduto", exact: true })).toBeVisible();

  // abre alertas - sujeiras de qualidade carregadas
  await page.goto(`/migrations/${mig.summary.migrationRunId}/alerts`);
  await expect(page.getByRole("heading", { name: "Alertas de qualidade" })).toBeVisible();
  await expect(page.getByText("CPF inválido: 123.456.789-00")).toBeVisible();
  await shot(page, "painel-alertas-1440-claro.png");

  // corrige CPF inválido (alerta)
  const row = page.locator("tr", { hasText: "123.456.789-00" });
  await row.getByRole("button", { name: "Corrigir" }).click();
  const dialog = page.locator("#correct-dialog");
  await expect(dialog).toBeVisible();
  await page.locator("#correct-value").fill("529.982.247-25");
  await page.locator("#correct-reason").fill("CPF corrigido com documento do cliente");
  await page.getByRole("button", { name: "Aplicar correção" }).click();
  await expect(page.getByRole("status")).toContainText("Correção aplicada com sucesso.");
  await page.waitForURL(/\/alerts/);

  // alerta resolvido
  await page.goto(`/migrations/${mig.summary.migrationRunId}/alerts?status=resolvido`);
  await expect(page.locator("tr", { hasText: "123.456.789-00" })).toBeVisible();
  await expect(page.locator("tr", { hasText: "RESOLVIDO" }).first()).toBeVisible();

  // verifica linha entrou/foi atualizada na tabela clientes
  await page.goto(`/migrations/${mig.summary.migrationRunId}/tables/clientes?q=Fabio`);
  await expect(page.getByText("529.982.247-25")).toBeVisible();

  // trilha registra quem/quando/antes/depois
  await page.goto(`/migrations/${mig.summary.migrationRunId}/audit`);
  await expect(page.getByRole("heading", { name: "Trilha de auditoria" })).toBeVisible();
  await expect(page.getByText("CORRECAO_ALERTA_APLICADA")).toBeVisible();
  await expect(page.getByText("admin@travessia.local").first()).toBeVisible();
  await expect(page.getByText("123.456.789-00").first()).toBeVisible();
  await expect(page.getByText("529.982.247-25").first()).toBeVisible();
  await shot(page, "painel-auditoria-1440-claro.png");

  // conferir via API
  const verifyRes = await page.request.get(`${baseURL}/api/migrations/${mig.summary.migrationRunId}/verify`);
  expect(verifyRes.ok()).toBeTruthy();
  const verify = await verifyRes.json();
  const countChecks = verify.checks.filter((c: { name: string }) => c.name.startsWith("contagem:"));
  expect(countChecks.every((c: { ok: boolean }) => c.ok)).toBeTruthy();
  const divs = verify.divergences.filter((d: { kind: string }) => d.kind === "TOTAL_VENDA_DIVERGENTE");
  expect(divs.map((d: { sourcePk: string }) => d.sourcePk).sort((a:string,b:string)=>Number(a)-Number(b))).toEqual(["17","79","85","150","152","226","237","246","266","280"]);
  const post = verify.divergences.filter((d: { kind: string }) => d.kind === "TOTAL_VENDA_DIVERGENTE_POS_CARGA");
  // Venda 77: divergência pós-carga explicada pela rejeição do item 212 (FK irrecuperável) — não é bug.
  expect(post.length).toBe(1);
  expect(post[0].sourcePk).toBe("77");

  // relatório
  await page.goto(`/migrations/${mig.summary.migrationRunId}/report`);
  await expect(page.getByText("Relatório de migração")).toBeVisible();
  await shot(page, "painel-relatorio-1440-claro.png");

  await context.close();
});

test("responsivo 360/768/1440 em tema claro e escuro sem overflow horizontal", async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  await ensureShots();

  // garante que existe migração (idempotente para este run e2e)
  const ctxSetup = await browser.newContext({ baseURL, locale: "pt-BR" });
  const pSetup = await ctxSetup.newPage();
  const loginRes = await pSetup.request.post(`${baseURL}/api/auth/login`, { data: { email: "admin@travessia.local", password: "travessia123" } });
  expect(loginRes.ok()).toBeTruthy();
  const list = await pSetup.request.get(`${baseURL}/api/migrations`);
  const listJson = await list.json() as { items: Array<{ id: string }> };
  let runId = listJson.items?.[0]?.id;
  if (!runId) {
    const migRes = await pSetup.request.post(`${baseURL}/api/migrations`, { data: { sourcePath: fixturePath } });
    expect(migRes.ok()).toBeTruthy();
    const migJson = await migRes.json() as { summary: { migrationRunId: string } };
    runId = migJson.summary.migrationRunId;
  }
  await ctxSetup.close();

  const viewports = [
    { name: "360", width: 360, height: 800 },
    { name: "768", width: 768, height: 1024 },
    { name: "1440", width: 1440, height: 900 },
  ];
  const themes = ["claro", "escuro"] as const;

  for (const theme of themes) {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, locale: "pt-BR" });
      await context.addInitScript((t) => { localStorage.setItem("travessia-theme", t === "escuro" ? "dark" : "light"); }, theme);
      const page = await context.newPage();
      await login(page);

      await expect(page.getByTestId("bridge-Clientes")).toBeVisible();
      await expectNoHorizontalOverflow(page, `resumo ${vp.name} ${theme}`);
      await runAxe(page, `resumo ${vp.name} ${theme}`);
      await assertContrast(page, `resumo ${vp.name} ${theme}`);
      await shot(page, `painel-resumo-${vp.name}-${theme}.png`);

      await page.goto(`/migrations/${runId}/rejections`);
      await expect(page.getByRole("heading", { name: "Rejeições" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `rejeicoes ${vp.name} ${theme}`);
      await runAxe(page, `rejeicoes ${vp.name} ${theme}`);
      await shot(page, `painel-rejeicoes-${vp.name}-${theme}.png`);

      await page.goto(`/migrations/${runId}/alerts`);
      await expect(page.getByRole("heading", { name: "Alertas de qualidade" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `alertas ${vp.name} ${theme}`);
      await runAxe(page, `alertas ${vp.name} ${theme}`);

      await page.goto(`/migrations/${runId}/audit`);
      await expect(page.getByRole("heading", { name: "Trilha de auditoria" })).toBeVisible();
      await expectNoHorizontalOverflow(page, `auditoria ${vp.name} ${theme}`);
      await runAxe(page, `auditoria ${vp.name} ${theme}`);

      await context.close();
    }
  }
});
