import { test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const shots = path.resolve("docs", "screenshots");
const frames = path.resolve("docs", "assets", ".frames");

test("kit de capturas: landing, hero, og e GIF @screenshots", async ({ page, browser }) => {
  test.setTimeout(120_000);
  fs.mkdirSync(shots, { recursive: true });
  fs.mkdirSync(frames, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem("travessia-theme", "light"));
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  const river = page.locator("[data-lp-river]");
  await river.scrollIntoViewIfNeeded();
  const steps = 16;
  for (let i = 0; i < steps; i++) {
    await page.screenshot({ path: path.join(frames, `f${String(i).padStart(2, "0")}.png`), clip: { x: 0, y: 0, width: 1280, height: 800 } });
    await page.waitForTimeout(220);
  }
  await page.waitForTimeout(800);
  await river.evaluate((el) => el.dispatchEvent(new Event("lp:finish")));
  await page.locator(".lp-reveal").evaluateAll((els) => els.forEach((el) => el.classList.add("is-in")));
  await page.addStyleTag({ content: "*,*::before,*::after{transition:none!important;animation:none!important}" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(shots, "landing-light.png"), fullPage: true });
  await page.screenshot({ path: path.join(shots, "hero.png"), clip: { x: 0, y: 0, width: 1280, height: 800 } });
  await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); });
  await page.screenshot({ path: path.join(shots, "landing-dark.png"), fullPage: true });

  const og = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await og.goto("http://127.0.0.1:18070/img/og.svg");
  await og.screenshot({ path: path.resolve("public", "img", "og.png") });
  await og.close();
  fs.copyFileSync(path.resolve("public", "img", "og.png"), path.join(shots, "og.png"));
  fs.mkdirSync(path.resolve("docs", "assets"), { recursive: true });
  execFileSync("/usr/bin/ffmpeg", ["-y", "-framerate", "5", "-i", path.join(frames, "f%02d.png"), "-vf", "scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse", path.resolve("docs", "assets", "preview.gif")], { stdio: "ignore" });
  fs.rmSync(frames, { recursive: true, force: true });
});
