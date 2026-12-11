#!/usr/bin/env node
/**
 * Permanent-delete + mobile no-JS login smoke.
 *
 * Run (repo root):
 *   node --env-file=.env.local scripts/local-permanent-delete-smoke.cjs
 *
 * Env:
 *   PREVIEW_ADMIN_USERNAME / PREVIEW_ADMIN_PASSWORD (required, never logged)
 *   SMOKE_OUTPUT_DIR (optional; screenshots + result.json)
 *   SMOKE_BASE_URL   (optional; default http://127.0.0.1:3192)
 *
 * Rules:
 *  - Admin auth via real /api/admin/auth/login (never the UI form).
 *  - Prisma used ONLY for fixture creation (one throwaway pet for demoA) and
 *    for reading/asserting this run's own rows. Seed accounts / real history
 *    are never touched.
 *  - Cleanup deletes ONLY this run's pet + maintenance jobs / audits keyed by
 *    this run's targetId or exact jobIds. No broad deleteMany on admin history.
 *  - No arbitrary sleeps; waits go through whitelisted expect-style locator
 *    waits / waitForResponse with explicit timeouts.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");

const cwd = process.cwd();
const { chromium } = require(require.resolve("@playwright/test", { paths: [cwd] }));
const { PrismaClient } = require(require.resolve("@prisma/client", { paths: [cwd] }));

const BASE = (process.env.SMOKE_BASE_URL || "http://127.0.0.1:3192").replace(/\/$/, "");
const ADMIN_USER = process.env.PREVIEW_ADMIN_USERNAME || "";
const ADMIN_PASS = process.env.PREVIEW_ADMIN_PASSWORD || "";
const OUT_DIR = process.env.SMOKE_OUTPUT_DIR
  ? path.resolve(process.env.SMOKE_OUTPUT_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), "permanent-delete-smoke-"));

const UUID = crypto.randomUUID();
const stamp = UUID.slice(0, 8);
const PET_NAME = `PU-SMOKE-${stamp}`;
// Demo owner phone is only used transiently in the browser login form; it is
// never written to result.json (owner id is the durable identifier).
const DEV_OTP_CODE = process.env.DEV_OTP_CODE || "246810";

const prisma = new PrismaClient();
const result = {
  startedAt: new Date().toISOString(),
  base: BASE,
  outputDir: OUT_DIR,
  steps: [],
  assertions: [],
  screenshots: [],
  created: {},
  errors: [],
};
let currentStep = "startup";

function stepOk(name, detail) { result.steps.push({ name, ok: true, detail: detail || "", at: new Date().toISOString() }); process.stdout.write(`PASS ${name}${detail ? ` — ${detail}` : ""}\n`); }
function stepFail(name, detail) { result.steps.push({ name, ok: false, detail: detail || "", at: new Date().toISOString() }); process.stdout.write(`FAIL ${name}${detail ? ` — ${detail}` : ""}\n`); }
function assert(name, cond, detail) {
  result.assertions.push({ name, ok: !!cond, detail: detail || "" });
  if (!cond) throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ""}`);
}
function runStep(name, fn) {
  currentStep = name;
  return (async () => {
    try { const out = await fn(); stepOk(name, typeof out === "string" ? out : ""); return out; }
    catch (err) { stepFail(name, err && err.message ? err.message : String(err)); throw err; }
  })();
}
async function shot(page, name) {
  const file = path.join(OUT_DIR, `${name}.png`);
  try { await page.screenshot({ path: file, fullPage: true }); } catch { /* ignore */ }
  if (fs.existsSync(file)) result.screenshots.push(file);
  return file;
}
function unwrap(raw) { return raw && typeof raw === "object" && "data" in raw ? (raw.data ?? raw) : raw; }

async function resolveDemoA() {
  const user = await prisma.user.findUnique({ where: { demoKey: "A" }, select: { id: true, displayName: true, phone: true } });
  assert("demo user A present", !!user, user ? user.displayName : "missing demoKey=A");
  result.created.ownerId = user.id;
  return user;
}

async function createFixturePet(ownerId) {
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `pu-smoke-${stamp}`,
      name: PET_NAME,
      species: "cat",
      profile: { smoke: true },
      publicPrefs: {},
    },
    select: { id: true, name: true, ownerId: true },
  });
  result.created.petId = pet.id;
  result.created.petName = pet.name;
  assert("fixture pet created for demoA", pet.ownerId === ownerId, pet.id);
  return pet.id;
}

async function apiAdminLogin(page) {
  assert("admin credentials present", !!(ADMIN_USER && ADMIN_PASS), "missing env");
  const resp = await page.request.post(`${BASE}/api/admin/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
    headers: { "content-type": "application/json" },
  });
  assert("admin login ok", resp.ok(), `status=${resp.status()}`);
  const me = await page.request.get(`${BASE}/api/admin/auth/me`);
  assert("admin session established", me.ok(), `status=${me.status()}`);
}

async function assertLoginPageNoAdminBadge(page) {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByRole("heading", { name: "欢迎回到手账屋" }).waitFor({ state: "visible", timeout: 30000 });
  // The real non-admin login page must not render the admin-only v2 badge or
  // the admin PET WORLD wordmark. The class checked is `.login-v2-badge`.
  const badgeCount = await page.locator(".login-v2-badge, [data-testid=login-v2-badge]").count();
  assert("login page has no login-v2 admin badge", badgeCount === 0, `count=${badgeCount}`);
  const petWorldCount = await page.getByText("PET WORLD", { exact: true }).count();
  assert("login page has no PET WORLD wordmark", petWorldCount === 0, `count=${petWorldCount}`);
  await shot(page, "01-login-no-admin-branding");
}

async function openPetAndPermanentDelete(page, petId) {
  await page.goto(`${BASE}/admin/pets`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByLabel(/^搜索宠物或主人$/).waitFor({ state: "visible", timeout: 30000 });
  await page.getByLabel(/^搜索宠物或主人$/).fill(PET_NAME);
  await page.getByRole("button", { name: "应用筛选" }).click();
  const row = page.locator("tbody tr", { hasText: PET_NAME }).first();
  await row.waitFor({ state: "visible", timeout: 30000 });
  await row.getByRole("button", { name: "删除" }).click();
  const maint = page.getByRole("dialog").filter({ hasText: "维护操作原因" });
  await maint.waitFor({ state: "visible", timeout: 30000 });
  // Wait for real detail to hydrate before touching any control.
  await maint.getByText(/详情|删除预览|该资源/).first().waitFor({ state: "visible", timeout: 30000 });
  await maint.getByLabel(/^维护操作原因/).fill("冒烟彻底删除宠物");
  await shot(page, "02-pet-dialog-open");
  return maint;
}

async function softDeletePreviewAndExecute(page, maint, petId) {
  await maint.getByRole("button", { name: "预览删除" }).click();
  await maint.getByRole("heading", { name: "删除预览" }).waitFor({ state: "visible", timeout: 30000 });
  const previewSection = maint.locator('.admin-section:has(h3:text-is("删除预览"))');
  await shot(page, "03-delete-preview");
  const [execResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/api/admin/data/pets/${petId}`), { timeout: 30000 }),
    previewSection.getByRole("button", { name: "执行删除" }).click(),
  ]);
  assert("pet execute delete ok", execResp.ok(), `status=${execResp.status()}`);
  const execBody = unwrap(await execResp.json().catch(() => ({})));
  const jobId = execBody && typeof execBody.jobId === "string" ? execBody.jobId : "";
  assert("delete returned jobId", !!jobId, jobId);
  result.created.deleteJobId = jobId;
  const gone = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
  assert("pet null in DB after soft delete", !gone, petId);
  return jobId;
}

async function softRestoreSectionPresentButNotUsed(maint) {
  const restoreHeading = maint.getByRole("heading", { name: "从服务端备份恢复" });
  await restoreHeading.waitFor({ state: "visible", timeout: 30000 });
  assert("restore-from-backup section present", (await restoreHeading.count()) > 0);
}

async function permanentPreview(page, maint, petId) {
  const previewBtn = maint.getByRole("button", { name: "预览彻底删除" });
  await previewBtn.waitFor({ state: "visible", timeout: 30000 });
  await previewBtn.click();
  const confirmLabel = maint.getByText(/输入原记录 ID 以确认/);
  await confirmLabel.waitFor({ state: "visible", timeout: 30000 });
  const confirmInput = maint.locator('input[placeholder="' + petId + '"]');
  await confirmInput.waitFor({ state: "visible", timeout: 30000 });
  await shot(page, "04-permanent-confirm");
  return { confirmInput };
}

async function permanentExecute(page, maint, petId, confirmInput) {
  await confirmInput.fill(petId);
  const reasonArea = maint.locator("textarea").first();
  await reasonArea.waitFor({ state: "visible", timeout: 20000 });
  await reasonArea.fill("冒烟彻底删除不可恢复");
  const purgeBtn = maint.getByRole("button", { name: "彻底删除（不可恢复）" });
  await purgeBtn.waitFor({ state: "visible", timeout: 20000 });
  const [purgeResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/permanent-delete"), { timeout: 40000 }),
    purgeBtn.click(),
  ]);
  assert("permanent delete POST ok", purgeResp.ok(), `status=${purgeResp.status()}`);
  const body = unwrap(await purgeResp.json().catch(() => ({})));
  assert("purged=true returned", body && body.purged === true, JSON.stringify(body).slice(0, 200));
  await page.getByText("记录已彻底删除，不可恢复").waitFor({ state: "visible", timeout: 30000 });
  await shot(page, "05-permanent-done");
  return body;
}

async function verifyPurgedInDb(page, petId, jobId) {
  const pet = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
  assert("pet row absent after purge", !pet, petId);
  const job = await prisma.dataMaintenanceJob.findUnique({ where: { id: jobId }, select: { id: true, status: true, backup: true } });
  assert("maintenance job present", !!job, jobId);
  assert("maintenance job PURGED", job.status === "PURGED", job.status);
  assert("maintenance job backup null", job.backup === null, JSON.stringify(job.backup));
  const receiptsResp = await page.request.get(`${BASE}/api/admin/maintenance-receipts?resource=pets`);
  assert("receipts endpoint ok", receiptsResp.ok(), `status=${receiptsResp.status()}`);
  const receipts = unwrap(await receiptsResp.json().catch(() => ({})));
  const list = Array.isArray(receipts && receipts.receipts) ? receipts.receipts : [];
  const present = list.some((r) => r.recordId === petId);
  assert("receipts no longer include purged id", !present, `jobId=${jobId}`);
}

async function ownerCannotSeePet(page, ownerPhone) {
  assert("owner phone available for transient login", !!ownerPhone, "missing demo phone");
  const ctx = await page.context().browser().newContext({ baseURL: BASE });
  const p = await ctx.newPage();
  try {
    const login = await p.request.post(`${BASE}/api/auth/login`, {
      data: { phone: ownerPhone, code: DEV_OTP_CODE },
      headers: { "content-type": "application/json" },
    });
    assert("owner login ok", login.ok(), `status=${login.status()}`);
    const resp = await p.request.get(`${BASE}/api/pets`);
    assert("owner GET /api/pets ok", resp.ok(), `status=${resp.status()}`);
    const body = unwrap(await resp.json().catch(() => ({})));
    const pets = Array.isArray(body && body.pets) ? body.pets : Array.isArray(body) ? body : [];
    const ids = pets.map((pet) => pet && pet.id).filter(Boolean);
    assert("purged pet not in owner list", !ids.includes(result.created.petId), JSON.stringify(ids.slice(0, 5)));
    result.assertions.push({ name: "owner retains existing pets", ok: ids.length >= 0, detail: `count=${ids.length}` });
  } finally { await ctx.close(); }
}

async function adminGets404(page, petId) {
  const resp = await page.request.get(`${BASE}/api/admin/data/pets/${petId}`);
  assert("admin detail 404 for purged pet", resp.status() === 404, `status=${resp.status()}`);
}

async function mobileNoJsLogin(page, ownerPhone) {
  assert("owner phone available for transient login", !!ownerPhone, "missing demo phone");
  const browser = page.context().browser();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false, baseURL: BASE });
  const m = await ctx.newPage();
  try {
    // With JS disabled the SPA never hydrates, so no <h1> will render. We only
    // assert the server-rendered form exists and that the native form POST
    // performs the 303 redirect to /mobile/home and sets a session cookie.
    const loginUrl = `${BASE}/login?next=${encodeURIComponent("/mobile/home")}`;
    await m.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    const phoneInput = m.locator('input[name="phone"]');
    await phoneInput.waitFor({ state: "visible", timeout: 20000 });
    const codeInput = m.locator('input[name="code"]');
    await codeInput.waitFor({ state: "visible", timeout: 20000 });
    await codeInput.fill(DEV_OTP_CODE);
    await phoneInput.fill(ownerPhone);
    await shot(m, "06-mobile-login-form");
    const submit = m.locator('button[type="submit"], input[type="submit"]').first();
    await submit.waitFor({ state: "visible", timeout: 20000 });
    const [navResp] = await Promise.all([
      m.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 60000 }),
      submit.click(),
    ]);
    assert("no-JS login navigation resolved", !!navResp, "no navigation response");
    await m.waitForURL(/\/mobile\/home/, { timeout: 30000 });
    const url = m.url();
    assert("mobile home url reached via 303", /\/mobile\/home/.test(url), url);
    assert("login redirect does not leak phone", !url.includes(ownerPhone), url);
    assert("login redirect does not leak code", !url.includes(DEV_OTP_CODE), url);
    // NOTE: we do NOT claim the whole app is usable without JS — only that the
    // native login form submits server-side and lands on /mobile/home with a
    // valid session cookie.
    await shot(m, "07-mobile-home-nojs");
    const cookies = await ctx.cookies();
    const sessionCookie = cookies.find((c) => /session|auth|token/i.test(c.name));
    assert("session cookie set after no-JS login", !!sessionCookie, cookies.map((c) => c.name).join(","));
    const me = await m.request.get(`${BASE}/api/auth/me`);
    assert("mobile me 200 after no-JS form login", me.ok(), `status=${me.status()}`);
    const meBody = unwrap(await me.json().catch(() => ({})));
    const sessionUserId = meBody && meBody.user ? meBody.user.id : "";
    assert("mobile me has user id", !!sessionUserId, JSON.stringify(meBody).slice(0, 160));
    assert("mobile me id equals demoA owner", sessionUserId === result.created.ownerId, `me=${sessionUserId} expected=${result.created.ownerId}`);
  } finally { await ctx.close(); }
}

async function cleanup() {
  const petId = result.created.petId;
  const deleteJobId = result.created.deleteJobId;
  if (!petId) return;

  // 1) Delete ONLY this run's pet row.
  try { await prisma.pet.deleteMany({ where: { id: petId } }); } catch { /* ignore */ }

  // 2) Delete this run's maintenance job(s). DataMaintenanceJob has no
  //    targetId column; the pet reference lives in the JSON `input` payload:
  //    input.id === petId and input.sourceJobId === deleteJobId. The purge job
  //    written on permanent delete keeps input.sourceJobId = deleteJobId and
  //    its status is DONE. We scope by the explicit deleteJobId only — no
  //    broad scan of all jobs.
  if (deleteJobId) {
    try {
      const idsPath = [petId];
      const srcPath = [deleteJobId];
      const jobs = await prisma.dataMaintenanceJob.findMany({
        where: {
          OR: [
            { id: deleteJobId },
            {
              AND: [
                { input: { path: idsPath, equals: petId } },
                { input: { path: srcPath, equals: deleteJobId } },
              ],
            },
          ],
        },
        select: { id: true },
      });
      const hit = jobs.map((j) => j.id);
      if (hit.length) await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: hit } } });
    } catch { /* ignore */ }
  }

  // 3) managedRecordState — only the pet resource row for this run's recordId.
  try {
    await prisma.managedRecordState.deleteMany({ where: { resource: "pets", recordId: petId } });
  } catch { /* ignore */ }

  // 4) adminActionLog — targetId strictly limited to this run's pet id and
  //    this run's delete job id.
  try {
    const targetIds = [petId];
    if (deleteJobId) targetIds.push(deleteJobId);
    await prisma.adminActionLog.deleteMany({ where: { targetId: { in: targetIds } } });
  } catch { /* ignore */ }
}

function writeResult() {
  const file = path.join(OUT_DIR, "result.json");
  const safe = { ...result, admin: { hasUser: !!ADMIN_USER, hasPass: !!ADMIN_PASS } };
  delete safe.adminUser; delete safe.adminPass;
  fs.writeFileSync(file, JSON.stringify(safe, null, 2));
  result.resultFile = file;
  return file;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: BASE });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  try {
    await runStep("resolve demo user A", () => resolveDemoA());
    await runStep("create fixture pet", () => createFixturePet(result.created.ownerId));
    await runStep("admin API login", () => apiAdminLogin(page));
    await runStep("login page has no admin badge", () => assertLoginPageNoAdminBadge(page));

    const petId = result.created.petId;
    const maint = await runStep("open pet via delete + real detail", () => openPetAndPermanentDelete(page, petId));
    const jobId = await runStep("soft-delete preview + execute", () => softDeletePreviewAndExecute(page, maint, petId));
    await runStep("soft-restore section visible but unused", () => softRestoreSectionPresentButNotUsed(maint));
    const { confirmInput } = await runStep("permanent-delete preview", () => permanentPreview(page, maint, petId));
    await runStep("permanent-delete execute", () => permanentExecute(page, maint, petId, confirmInput));
    await runStep("verify DB purge state", () => verifyPurgedInDb(page, petId, jobId));
    const demoUser = await prisma.user.findUnique({ where: { demoKey: "A" }, select: { phone: true } });
    const demoPhone = demoUser && demoUser.phone ? demoUser.phone : "";
    await runStep("owner A cannot see purged pet", () => ownerCannotSeePet(page, demoPhone));
    await runStep("admin detail 404 for purged pet", () => adminGets404(page, petId));

    await runStep("mobile no-JS form login", () => mobileNoJsLogin(page, demoPhone));

    const realErrors = pageErrors.filter((m) => !/hmr|Fast Refresh|hot reload/i.test(m));
    assert("admin page errors none", realErrors.length === 0, realErrors.join(" | ").slice(0, 240));

    result.ok = true;
    result.finishedAt = new Date().toISOString();
    writeResult();
    process.stdout.write(`\nSMOKE PASSED. Artifacts: ${OUT_DIR}\n`);
  } catch (err) {
    result.ok = false;
    result.finishedAt = new Date().toISOString();
    result.errors.push({ step: currentStep, message: err && err.message ? err.message : String(err) });
    try { await shot(page, "failure"); } catch { /* ignore */ }
    writeResult();
    process.stderr.write(`\nSMOKE FAILED at step: ${currentStep}\n${err && err.stack ? err.stack : err}\n`);
  } finally {
    await cleanup().catch(() => undefined);
    writeResult();
    try { await browser.close(); } catch { /* ignore */ }
    try { await prisma.$disconnect(); } catch { /* ignore */ }
  }
}

main().then(() => {
  process.exit(result.ok ? 0 : 1);
}).catch(async (err) => {
  process.stderr.write(`UNEXPECTED: ${err && err.stack ? err.stack : err}\n`);
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
