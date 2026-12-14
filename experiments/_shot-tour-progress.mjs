import { chromium } from "@playwright/test";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });

await page.goto("http://localhost:3000/login");
await page.fill('input[name="phone"]', "13800138000");
await page.fill('input[name="code"]', "246810");
await page.click('button[type="submit"]');
await page.waitForURL(/mobile/, { timeout: 25000 });
await page.request.post("http://localhost:3000/api/pets/seed-sample");

await page.goto("http://localhost:3000/mobile/home");
await page.evaluate(() => {
  localStorage.setItem(
    "shanhai_onboarding_tour_v1",
    JSON.stringify({ active: true, dismissed: false, completed: false, step: 2, visitedScrapbook: false }),
  );
  localStorage.setItem("shanhai_onboarding_tour_trail_v1", "[]");
});
await page.reload();
await page.waitForSelector("#sh-tour-card .sh-tour-dots", { timeout: 15000 });
await page.waitForTimeout(1000);

const readProgress = async () =>
  page.evaluate(() => {
    const dots = document.querySelector(".sh-tour-dots");
    const fill = document.querySelector(".sh-tour-dots-fill");
    const active = document.querySelector(".sh-tour-dots-marks span.active");
    return {
      now: dots?.getAttribute("aria-valuenow"),
      width: fill?.style.width || getComputedStyle(fill).width,
      p: fill?.style.getPropertyValue("--p"),
      activeIndex: active ? [...active.parentElement.children].indexOf(active) + 1 : null,
      badge: document.querySelector(".sh-tour-badge span:last-child")?.textContent,
      title: document.querySelector(".sh-tour-title")?.textContent,
      js: [...document.scripts].some((s) => s.src.includes("onboarding-tour.js?v=20261213i")),
    };
  });

const before = await readProgress();
await page.click("[data-tour-prev]");
await page.waitForTimeout(1600);
const afterPrev = await readProgress();
await page.click("[data-tour-next]");
await page.waitForTimeout(1600);
const afterNext = await readProgress();

await page.screenshot({ path: "experiments/home-lift-2026-12-13/live-tour-progress.png" });
console.log({ before, afterPrev, afterNext });
await browser.close();
