#!/usr/bin/env node
/**
 * Local browser smoke for phone login (demo phone + freshly created test phone).
 * Requires: BASE_URL reachable, DEMO_MODE=true for demo branch, real PostgreSQL.
 * Only touches users/sessions belonging to the freshly created test phone.
 */
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomInt } = require("node:crypto");

const BASE_URL = process.env.BASE_URL || "http://localhost:3192";
const DEMO_PHONE = process.env.SMOKE_DEMO_PHONE || "13800000001";
const DEV_OTP_CODE = process.env.DEV_OTP_CODE || "246810";
const WRONG_CODE = "000000";
const NEW_PHONE = "19999" + String(randomInt(0, 1_000_000)).padStart(6, "0");
const OUT_DIR = process.env.OUT_DIR || (process.env.TEMP || os.tmpdir());

function tail4(p) { return String(p).slice(-4); }
function log(step, extra) { console.log(`[smoke] ${step}${extra ? " " + JSON.stringify(extra) : ""}`); }

async function loadPlaywright() {
  try { return require("@playwright/test"); }
  catch { throw new Error("@playwright/test is required (pnpm exec playwright install chromium)"); }
}

async function fillLogin(page, phone, code) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.getByLabel("手机号").waitFor({ state: "visible", timeout: 60_000 });
  const phoneInput = page.getByLabel("手机号");
  const codeInput = page.getByLabel("验证码");
  await phoneInput.fill("");
  await phoneInput.type(phone, { delay: 20 });
  await codeInput.fill("");
  await codeInput.type(code, { delay: 20 });
  await page.getByRole("button", { name: /进入山海同栖/ }).click();
}

async function waitLoggedIn(page, label) {
  // Leave /login first, then verify identity with a real /me fetch. Do NOT wait
  // for networkidle here: HMR sockets / external fonts keep the page busy.
  await page.waitForURL((url) => !/\/login(?:\?|$)/.test(url.pathname), { timeout: 60_000 });
  const me = await page.evaluate(async () => {
    const res = await fetch("/api/auth/me", { cache: "no-store" });
    if (!res.ok) return { ok: false, status: res.status };
    const json = await res.json();
    return { ok: true, status: res.status, userId: json?.data?.user?.id };
  });
  if (!me.ok) throw new Error(`${label}: /me not authenticated (${me.status})`);
  if (!me.userId) throw new Error(`${label}: /me missing data.user.id`);
  return me;
}

async function verifyWrongCodeRejected(browser, phone) {
  // 全新 context：排除残留 cookie 导致的"已登录"假象。
  const wrongCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const wrongPage = await wrongCtx.newPage();
    await wrongPage.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await wrongPage.getByLabel("手机号").fill(phone);
    await wrongPage.getByLabel("验证码").fill(WRONG_CODE);
    const [response] = await Promise.all([
      wrongPage.waitForResponse((res) => res.url().includes("/api/auth/login") && res.request().method() === "POST", { timeout: 20_000 }),
      wrongPage.getByRole("button", { name: /进入山海同栖/ }).click(),
    ]);
    const status = response.status();
    // 真实 POST 错码: 必须 401, 或表单 303(SSR 兜底跳回 /login?loginError=code)。绝不能把 303 当 unexpected success。
    if (status !== 401 && status !== 303) {
      throw new Error(`wrong code: expected POST /api/auth/login -> 401 or 303, got ${status}`);
    }
    if (status === 303) {
      // SSR 表单兜底: 必须携带 loginError=code, 且未跳去成功页。
      const location = response.headers()["location"] || "";
      if (!/loginError=code/.test(location)) {
        throw new Error(`wrong code: 303 location missing loginError=code (got ${location || "<empty>"})`);
      }
      if (/\/redirectmobilehome/.test(location) || /\/mobile\/home/.test(location)) {
        throw new Error(`wrong code: 303 location looks like success (${location})`);
      }
    }
    // 真实 SSR 兜底文案是“验证码不正确，请重新输入”，非精确“验证码不正确”。
    await wrongPage.getByText(/验证码不正确/).waitFor({ state: "visible", timeout: 10_000 });
    if (!/\/login/.test(wrongPage.url())) throw new Error("wrong code: unexpectedly navigated away from /login");
    const me = await wrongPage.evaluate(async () => (await fetch("/api/auth/me", { cache: "no-store" })).status);
    if (me === 200) throw new Error("wrong code: /me authenticated unexpectedly");
    log("wrong-code-rejected", { phoneTail: tail4(phone), status: response.status() });
  } finally {
    await wrongCtx.close();
  }
}

async function cleanup(prisma) {
  const user = await prisma.user.findUnique({ where: { phone: NEW_PHONE }, include: { _count: { select: { pets: true } } } });
  if (!user) return;
  const hasBusiness = user._count.pets > 0;
  if (hasBusiness) { log("cleanup-skip", { reason: "user has pets" }); return; }
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await prisma.user.deleteMany({ where: { id: user.id, phone: NEW_PHONE } });
  log("cleanup-done", { phoneTail: tail4(NEW_PHONE) });
}

(async () => {
  const { chromium } = await loadPlaywright();
  await fs.mkdir(OUT_DIR, { recursive: true });

  // Import the project's Prisma client for final cleanup only.
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();

  const browser = await chromium.launch();
  try {
    const demoCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const demoPage = await demoCtx.newPage();
    log("demo-fill", { phoneTail: tail4(DEMO_PHONE), newPhoneTail: tail4(NEW_PHONE) });
    await fillLogin(demoPage, DEMO_PHONE, DEV_OTP_CODE);
    const demoMe = await waitLoggedIn(demoPage, "demo");
    await demoPage.screenshot({ path: path.join(OUT_DIR, "login-after-demo.png") });
    await demoPage.goto(`${BASE_URL}/mobile/home`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await demoPage.screenshot({ path: path.join(OUT_DIR, "mobile-home-demo.png") });
    log("demo-ok", { userId: tail4(demoMe.userId || "") });
    await demoCtx.close();

    const newCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const newPage = await newCtx.newPage();
    await fillLogin(newPage, NEW_PHONE, DEV_OTP_CODE);
    const firstMe = await waitLoggedIn(newPage, "new-user");
    await newPage.goto(`${BASE_URL}/mobile/home`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await newPage.screenshot({ path: path.join(OUT_DIR, "mobile-home-new.png") });
    await newPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    const reloadMe = await newPage.evaluate(async () => {
      const res = await fetch("/api/auth/me", { cache: "no-store" });
      return res.ok ? (await res.json()).data.user.id : null;
    });
    if (!reloadMe || reloadMe !== firstMe.userId) throw new Error("new-user: session lost after reload");
    log("new-user-first-ok", { userId: tail4(firstMe.userId) });

    await newCtx.clearCookies();
    await fillLogin(newPage, NEW_PHONE, DEV_OTP_CODE);
    const secondMe = await waitLoggedIn(newPage, "new-user-second");
    if (secondMe.userId !== firstMe.userId) throw new Error("new-user: second login produced a different user id");
    log("new-user-relogin-same-id", { userId: tail4(secondMe.userId) });

    await verifyWrongCodeRejected(browser, NEW_PHONE);
    await newCtx.close();

    console.log(JSON.stringify({ ok: true, outDir: OUT_DIR, newPhoneTail: tail4(NEW_PHONE) }));
  } finally {
    await browser.close();
    try { await cleanup(prisma); } finally { await prisma.$disconnect(); }
  }
})().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
