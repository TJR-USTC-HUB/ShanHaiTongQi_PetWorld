/**
 * Capture UI-lift confirmation screenshots into experiments/ui-lift-2026-12-12.
 * Usage: pnpm exec tsx scripts/ui-lift-screenshots.ts [baseUrl]
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

const base = (process.argv[2] || "http://localhost:3000").replace(/\/$/, "");
const outDir = path.join(process.cwd(), "experiments", "ui-lift-2026-12-12");

async function shot(page: import("@playwright/test").Page, name: string, width = 390, height = 844) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(outDir, name), fullPage: false });
  console.log("wrote", name);
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  const go = async (url: string) => {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForTimeout(700);
  };

  await go(`${base}/login`);
  await shot(page, "01-login-default.png");
  await page.getByRole("button", { name: "进入山海同栖" }).click({ force: true }).catch(() => {});
  await page.waitForTimeout(300);
  await shot(page, "02-login-validation.png");

  const login = await page.request.post(`${base}/api/auth/demo`, { data: { demoKey: "A" } });
  if (!login.ok()) {
    const phoneLogin = await page.request.post(`${base}/api/auth/login`, {
      data: { phone: "13800000001", code: "246810" },
    });
    if (!phoneLogin.ok()) throw new Error(`demo/login failed: ${login.status()}/${phoneLogin.status()}`);
  }

  for (const [route, file] of [
    ["/mobile/home", "03-mobile-home.png"],
    ["/mobile/publish", "04-mobile-publish.png"],
    ["/mobile/service", "05-mobile-service.png"],
    ["/mobile/archive", "06-mobile-archive.png"],
    ["/mobile/me", "07-mobile-me.png"],
  ] as const) {
    await go(`${base}${route}`);
    await shot(page, file);
  }

  await go(`${base}/mobile/me`);
  const switchRole = page.getByRole("button", { name: /切换身份/ });
  if (await switchRole.count()) {
    await switchRole.first().click();
    await page.waitForTimeout(500);
    await shot(page, "08-mobile-sitter-tasks.png");
  }

  await go(`${base}/mobile/pocket`);
  await shot(page, "09-pocket-p1.png");
  await go(`${base}/mobile/pocket/scrapbook`);
  await shot(page, "17-pocket-scrapbook.png");

  await go(`${base}/addresses`);
  await shot(page, "10-addresses-list.png");
  const add = page.getByRole("button", { name: /新增地址|添加第一个地址/ });
  if (await add.count()) {
    await add.first().click();
    await page.waitForTimeout(400);
    await shot(page, "11-addresses-form.png");
  }

  await go(`${base}/admin/login`).catch(async () => {
    await go(`${base}/admin`);
  });
  await shot(page, "12-admin-entry-390.png");
  await shot(page, "13-admin-entry-1280.png", 1280, 800);

  const probes: Record<string, string> = {};
  const zhihuApi = await page.request.get(`${base}/api/auth/zhihu/status`);
  probes.zhihuStatus = String(zhihuApi.status());
  const zhihuPage = await page.request.get(`${base}/integrations/zhihu`, { maxRedirects: 0 });
  probes.zhihuPage = String(zhihuPage.status());
  await go(`${base}/assistant?conversationId=probe-conv`);
  probes.assistantFinalUrl = page.url();
  await go(`${base}/mobile?view=publish`);
  probes.mobileViewFinalUrl = page.url();
  await go(`${base}/mobile/publish?conversationId=probe-conv`);
  probes.publishWithConversation = page.url();
  probes.pinnedConversationJs = await page.evaluate(() => {
    const nav = (window as unknown as { petWorldOwner?: { pinnedConversationId?: string } }).petWorldOwner;
    return nav?.pinnedConversationId || "";
  });
  await go(`${base}/login`);
  probes.hasZhihuLoginButton = String((await page.getByRole("button", { name: /知乎/ }).count()) > 0);

  await writeFile(path.join(outDir, "probes.json"), JSON.stringify(probes, null, 2), "utf8");
  console.log("probes", probes);
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
