import { test, expect } from "@playwright/test";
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

test.describe("landing pública", () => {
  test("axe sem violações graves, com color-contrast ativo", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // todas as seções visíveis, sem opacidade zero
    await page.goto("/");
    await expect(page.locator("#ponte")).toHaveAttribute("data-ponte", "completa", { timeout: 10_000 });
    const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
    expect(results.violations.map((v) => ({ id: v.id, nodes: v.nodes.length }))).toEqual([]);
  });

  test("botões e links têm contraste calculado >= 4.5", async ({ page }) => {
    await page.goto("/");
    const ratios = await page.evaluate(() => {
      const parse = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      return [...document.querySelectorAll("a.btn, nav a")].map((el) => {
        const cs = getComputedStyle(el);
        let bg = cs.backgroundColor;
        let node: Element | null = el;
        while (node && /rgba\(.*,\s*0\)|transparent/.test(bg)) { node = node.parentElement; bg = node ? getComputedStyle(node).backgroundColor : "rgb(255,255,255)"; }
        return { text: el.textContent?.trim(), fg: parse(cs.color), bg: parse(bg) };
      });
    });
    expect(ratios.length).toBeGreaterThan(4);
    for (const r of ratios) {
      const [a, b] = [luminance(r.fg), luminance(r.bg)].sort((x, y) => y - x);
      expect((a + 0.05) / (b + 0.05), `contraste de "${r.text}"`).toBeGreaterThanOrEqual(4.5);
    }
  });

  for (const v of viewports) {
    test(`sem rolagem horizontal em ${v.w}px`, async ({ page }) => {
      await page.setViewportSize({ width: v.w, height: v.h });
      await page.goto("/");
      const diff = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(diff).toBeLessThanOrEqual(1);
    });
  }

  test("sem reduced-motion a ponte anima e termina completa com o selo", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveClass(/anima/);
    await expect(page.locator("#ponte")).toHaveAttribute("data-ponte", "animando");
    await expect(page.locator("#ponte")).toHaveAttribute("data-ponte", "completa", { timeout: 10_000 });
    await expect(page.locator(".contadores dd").first()).toHaveText("1291", { timeout: 5_000 });
    await expect(page.locator(".selo")).toHaveClass(/feito/);
  });

  test("com reduced-motion nada anima e tudo já está no estado final", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.locator("#ponte")).toHaveAttribute("data-ponte", "completa");
    await expect(page.locator("html")).not.toHaveClass(/anima/);
    const opac = await page.locator("#como").evaluate((el) => getComputedStyle(el).opacity);
    expect(opac).toBe("1");
    const texts = await page.locator(".contadores dd").allTextContents();
    expect(texts).toEqual(["1291", "1290", "1"]);
  });

  test("SEO e links essenciais", async ({ page, request }) => {
    await page.goto("/");
    await expect(page).toHaveTitle(/Travessia/);
    expect(await page.locator('meta[name="description"]').getAttribute("content")).toMatch(/Access/);
    expect(await page.locator('meta[property="og:image"]').getAttribute("content")).toBe("/img/og.svg");
    expect(await page.locator('link[rel="canonical"]').getAttribute("href")).toBe("/");
    for (const path of ["/robots.txt", "/sitemap.xml", "/manifest.webmanifest", "/img/favicon.svg", "/img/og.svg", "/img/painel-resumo.webp", "/login"]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
    }
    const hrefs = await page.locator("a[href]").evaluateAll((els) => els.map((a) => a.getAttribute("href")));
    expect(hrefs).toContain("https://edsondev.com.br");
    expect(hrefs).toContain("/login");
  });
});
