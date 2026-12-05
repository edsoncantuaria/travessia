import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const viewports = [
  { w: 360, h: 800 },
  { w: 768, h: 1024 },
  { w: 1440, h: 900 },
];

function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function finish(page: Page) {
  await page.locator("[data-lp-river]").evaluate((el) => el.dispatchEvent(new Event("lp:finish")));
  await page.locator(".lp-reveal").evaluateAll((els) => els.forEach((el) => el.classList.add("is-in")));
  await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
}

async function settle(page: Page, theme: "light" | "dark") {
  await page.addInitScript((t) => localStorage.setItem("travessia-theme", t), theme);
  await page.goto("/");
  await finish(page);
}

test.describe("landing pública", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`axe com color-contrast ativo no tema ${theme}`, async ({ page }) => {
      await settle(page, theme);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.length }))).toEqual([]);
    });

    test(`botões e links têm contraste calculado >= 4.5 no tema ${theme}`, async ({ page }) => {
      await settle(page, theme);
      const ratios = await page.evaluate(() => {
        const parse = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        return [...document.querySelectorAll("a.btn, button.btn, .lp-seal")].map((el) => {
          const cs = getComputedStyle(el);
          let bg = cs.backgroundColor;
          let node: Element | null = el;
          while (node && /rgba\(.*,\s*0\)|transparent/.test(bg)) {
            node = node.parentElement;
            bg = node ? getComputedStyle(node).backgroundColor : "rgb(255, 255, 255)";
          }
          return { text: el.textContent?.trim(), fg: parse(cs.color), bg: parse(bg) };
        });
      });
      expect(ratios.length).toBeGreaterThan(4);
      for (const r of ratios) {
        const [a, b] = [luminance(r.fg), luminance(r.bg)].sort((x, y) => y - x);
        expect((a + 0.05) / (b + 0.05), `contraste de "${r.text}"`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  for (const v of viewports) {
    test(`sem rolagem horizontal em ${v.w}px`, async ({ page }) => {
      await page.setViewportSize({ width: v.w, height: v.h });
      await page.goto("/");
      await finish(page);
      const diff = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(diff).toBeLessThanOrEqual(1);
    });
  }

  test("sem reduced-motion as pontes atravessam, os contadores chegam ao valor real e os selos aparecem", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await page.locator("[data-lp-river]").scrollIntoViewIfNeeded();
    await expect(page.locator("[data-lp-bridge].is-done")).toHaveCount(5, { timeout: 10_000 });
    const totals = await page.locator("[data-lp-total]").allTextContents();
    expect(totals).toEqual(["1291", "1290", "1", "8"]);
    for (const n of await page.locator("[data-lp-n]").allTextContents()) expect(Number(n)).toBeGreaterThanOrEqual(0);
    await expect(page.locator(".lp-seal").first()).toBeVisible();
  });

  test("com reduced-motion tudo já está no estado final e o botão de reproduzir some", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator("[data-lp-bridge].is-done")).toHaveCount(5);
    await expect(page.locator("[data-lp-replay]")).toBeHidden();
    expect(await page.locator("#como").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    expect(await page.locator("[data-lp-total]").allTextContents()).toEqual(["1291", "1290", "1", "8"]);
  });

  test("a tela de login não exibe credenciais de teste", async ({ page }) => {
    await page.goto("/login");
    await expect(page.locator("body")).not.toContainText(/travessia123|@travessia\.local/);
  });

  test("SEO, ativos e links essenciais", async ({ page, request }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Travessia/);
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toMatch(/Access/);
    expect(await page.locator('meta[property="og:image"]').getAttribute("content")).toBe("/img/og.png");
    expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe("/");
    for (const path of ["/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/img/favicon.svg", "/img/og.png", "/login"]) {
      expect((await request.get(path)).status(), path).toBe(200);
    }
    const hrefs = await page.locator("a[href]").evaluateAll((els) => els.map((a) => a.getAttribute("href")));
    expect(hrefs).toContain("/login");
  });
});
