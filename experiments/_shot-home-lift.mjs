import { chromium } from "@playwright/test";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.addInitScript(() => {
  localStorage.setItem(
    "shanhai_onboarding_tour_v1",
    JSON.stringify({ active: false, dismissed: true, completed: true, step: 6, visitedScrapbook: true }),
  );
});
await page.goto("http://localhost:3000/login");
await page.fill('input[name="phone"]', "13800138000");
await page.fill('input[name="code"]', "246810");
await page.click('button[type="submit"]');
await page.waitForURL(/mobile/, { timeout: 25000 });
const seed = await page.request.post("http://localhost:3000/api/pets/seed-sample");
console.log("seed", seed.status());
await page.goto("http://localhost:3000/mobile/home");
await page.waitForSelector("[data-home-lift='b-concept']", { timeout: 15000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: "experiments/home-lift-2026-12-13/live-home-torn-overlay.png" });
const papers = await page.locator(".home-b-paper").count();
const box = await page.locator(".home-b-sheet").first().boundingBox();
console.log({
  title: await page.locator(".home-b-sheet-title").first().textContent(),
  idcard: await page.locator(".home-b-idcard strong").first().textContent(),
  moments: await page.locator(".home-b-moments-head strong").first().textContent(),
  polaroids: await page.locator(".home-b-polaroid").count(),
  papers,
  sheetH: box?.height,
  css: await page.evaluate(() =>
    [...document.querySelectorAll("link[rel=stylesheet]")].some((l) => l.href.includes("companion-home.css?v=20261213i")),
  ),
  assetsOk: await page.evaluate(async () => {
    const urls = [
      "/assets/home-b/sheet-greeting-torn.png",
      "/assets/home-b/sheet-moments-torn.png",
      "/assets/home-b/bg-parchment.jpg",
      "/assets/home-b/polaroid-empty-bg.png",
    ];
    const checks = await Promise.all(urls.map(async (u) => (await fetch(u)).ok));
    return checks.every(Boolean);
  }),
});
await browser.close();
