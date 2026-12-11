#!/usr/bin/env node
/**
 * Deleted-view smoke: mobile pocket page reacts to a real soft delete.
 *
 * Run (repo root):
 *   node --env-file=.env.local scripts/local-deleted-views-smoke.cjs
 *
 * Env:
 *   SMOKE_ADMIN_USERNAME / SMOKE_ADMIN_PASSWORD (required, never logged)
 *   DATABASE_URL (existing, Prisma uses it)
 *   SMOKE_OUTPUT_DIR (optional screenshots + result.json)
 *   SMOKE_BASE_URL   (optional; default http://127.0.0.1:3192)
 *
 * Rules:
 *  - Admin auth via real /api/admin/auth/login only.
 *  - Prisma used ONLY to build one throwaway pet fixture and read this run's rows.
 *  - Cleanup deletes ONLY this run's fixture pet + its jobs/audits. Never touches
 *    seed accounts or real history. All other data preserved.
 *  - No cookie/env leakage into result.json.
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
const ADMIN_USER = process.env.SMOKE_ADMIN_USERNAME || "";
const ADMIN_PASS = process.env.SMOKE_ADMIN_PASSWORD || "";
const OUT_DIR = process.env.SMOKE_OUTPUT_DIR
  ? path.resolve(process.env.SMOKE_OUTPUT_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), "deleted-views-smoke-"));
const DEV_OTP_CODE = process.env.DEV_OTP_CODE || "246810";

const UUID = crypto.randomUUID();
const stamp = UUID.slice(0, 8);
const PET_NAME = `DELETED-VIEW-${stamp}`;

const prisma = new PrismaClient();
const result = {
  startedAt: new Date().toISOString(),
  base: BASE,
  outputDir: OUT_DIR,
  steps: [],
  assertions: [],
  screenshots: [],
  created: {}
,
  errors: [],
};
let currentStep = "startup";
const fixture = { petId: "", ownerId: "", jobIds: [] };
const rawEvents = [];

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
  fixture.ownerId = user.id;
  return user;
}

async function createFixturePet(ownerId) {
  const pet = await prisma.pet.create({
    data: { ownerId, slug: `deleted-view-${stamp}`, name: PET_NAME, species: "cat", profile: { smoke: true }, publicPrefs: {} },
    select: { id: true, name: true, ownerId: true },
  });
  fixture.petId = pet.id;
  assert("fixture pet created for demoA", pet.ownerId === ownerId, pet.id);
  return pet.id;
}

async function adminApiLogin(page) {
  assert("admin credentials present", !!(ADMIN_USER && ADMIN_PASS), "missing env");
  const resp = await page.request.post(`${BASE}/api/admin/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
    headers: { "content-type": "application/json" },
  });
  assert("admin login ok", resp.ok(), `status=${resp.status()}`);
  const me = await page.request.get(`${BASE}/api/admin/auth/me`);
  assert("admin session established", me.ok(), `status=${me.status()}`);
}

async function ownerLogin(ctx, ownerPhone) {
  const body = await ctx.request.post(`${BASE}/api/auth/login`, { data: { phone: ownerPhone, code: DEV_OTP_CODE }, headers: { "content-type": "application/json" } });
  assert("owner login ok", body.ok(), `status=${body.status()}`);
  return ctx;
}

/** Real endpoint: /api/pets/:id/pocket — init then GET. */
async function initAndGetPocket(ctx, petId) {
  const initResp = await ctx.request.post(`${BASE}/api/pets/${encodeURIComponent(petId)}/pocket/init`, { data: {}, headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() } });
  assert("pocket init 2xx", initResp.ok(), `status=${initResp.status()}`);
  const getResp = await ctx.request.get(`${BASE}/api/pets/${encodeURIComponent(petId)}/pocket`);
  assert("pocket GET 2xx", getResp.ok(), `status=${getResp.status()}`);
  const body = unwrap(await getResp.json().catch(() => ({})));
  assert("pocket GET initialized", body && body.initialized === true, JSON.stringify(body).slice(0, 120));
  return body;
}

/**
 * Two-step admin deletion for one resource/record:
 *   GET detail -> PREVIEW_DELETE -> EXECUTE_DELETE(expectedRevision from detail).state.revision).
 * Returns the EXECUTE jobId. Never bypasses the business operation.
 */
async function deleteResourceViaAdmin(page, resource, id, reason) {
  const url = `${BASE}/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`;
  const detailResp = await page.request.get(url);
  assert(`${resource} detail GET ok`, detailResp.ok(), `status=${detailResp.status()}`);
  const detailBody = unwrap(await detailResp.json().catch(() => ({})));
  const revision = detailBody && detailBody.state && detailBody.state.revision;
  assert(`${resource} detail revision present`, revision !== undefined && revision !== null, String(revision));

  const previewKey = crypto.randomUUID();
  const previewResp = await page.request.post(url, {
    data: { action: "PREVIEW_DELETE", reason, idempotencyKey: previewKey },
    headers: { "content-type": "application/json" },
  });
  assert(`${resource} PREVIEW_DELETE ok`, previewResp.ok(), `status=${previewResp.status()}`);
  const previewBody = unwrap(await previewResp.json().catch(() => ({})));
  const previewId = previewBody && typeof previewBody.previewId === "string" ? previewBody.previewId : "";
  assert(`${resource} preview returns previewId`, !!previewId, previewId);

  const execKey = crypto.randomUUID();
  const execResp = await page.request.post(url, {
    data: { action: "EXECUTE_DELETE", previewId, expectedRevision: revision, reason, idempotencyKey: execKey },
    headers: { "content-type": "application/json" },
  });
  assert(`${resource} EXECUTE_DELETE ok`, execResp.ok(), `status=${execResp.status()}`);
  const execBody = unwrap(await execResp.json().catch(() => ({})));
  const jobId = execBody && typeof execBody.jobId === "string" ? execBody.jobId : "";
  assert(`${resource} execute returns jobId`, !!jobId, jobId);
  if (jobId) fixture.jobIds.push(jobId);
  return jobId;
}

async function deleteViaAdmin(page, petId) {
  const reason = "冒烟：软删除移动端档案";
  // Pocket twin may FK-block pet deletion; soft delete it first via the same real flow.
  const twin = await prisma.petPocketTwin.findUnique({ where: { petId }, select: { id: true } });
  if (twin && twin.id) {
    const twinJob = await deleteResourceViaAdmin(page, "pocket-twins", twin.id, reason);
    result.created.twinDeleteJobId = twinJob;
    const twinGone = await prisma.petPocketTwin.findUnique({ where: { id: twin.id }, select: { id: true } });
    assert("pocket twin null after soft delete", !twinGone, twin.id);
  }
  const petJob = await deleteResourceViaAdmin(page, "pets", petId, reason);
  const gone = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
  assert("pet null after soft delete", !gone, petId);
  return petJob;
}

async function dispatchFocus(page) {
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); document.dispatchEvent(new Event("visibilitychange")); });
}

async function assertRemovedPanelVisible(page) {
  const heading = page.getByRole("heading", { name: "此档案已移除" });
  await heading.waitFor({ state: "visible", timeout: 15000 });
  assert("removed panel heading visible", (await heading.count()) > 0);
  const nameCount = await page.getByText(PET_NAME, { exact: true }).count();
  assert("deleted pet name no longer rendered", nameCount === 0, `count=${nameCount}`);
}

async function ownerPetsExclude(ctx, petId) {
  const resp = await ctx.request.get(`${BASE}/api/pets`);
  assert("owner GET /api/pets ok", resp.ok(), `status=${resp.status()}`);
  const body = unwrap(await resp.json().catch(() => ({})));
  const pets = Array.isArray(body && body.pets) ? body.pets : Array.isArray(body) ? body : [];
  const ids = pets.map((p) => p && p.id).filter(Boolean);
  assert("deleted pet absent from /api/pets", !ids.includes(petId), JSON.stringify(ids.slice(0, 8)));
}

async function focusTimerCleared(page, petId) {
  // Seed the exact fixture focus key so readFocus hydrates after reload.
  const key = `petworld:pocket:focus:${fixture.ownerId}:${petId}`;
  await page.evaluate((k) => {
    const state = { end: Date.now() + 1500000, paused: 0 };
    localStorage.setItem(k, JSON.stringify(state));
  }, key);
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByRole("combobox", { name: "选择口袋空间的宠物" }).waitFor({ state: "visible", timeout: 30000 });
  assert("pocket pet select shows fixture pet", (await page.getByRole("combobox", { name: "选择口袋空间的宠物" }).inputValue()) === petId, petId);
  const seeded = await page.evaluate((k) => {
    try { const v = JSON.parse(localStorage.getItem(k) || "{}"); return typeof v.end === "number" && v.end > Date.now(); } catch { return false; }
  }, key);
  assert("focus storage seeded for fixture key", seeded === true, key);
  result.assertions.push({ name: "focus storage seeded", ok: true, detail: key });
}

async function assertFocusCleared(page, petId) {
  const key = `petworld:pocket:focus:${fixture.ownerId}:${petId}`;
  const cleared = await page.evaluate((k) => {
    const raw = localStorage.getItem(k);
    if (raw === null) return true; // missing accepted
    try {
      const v = JSON.parse(raw);
      const endZero = !v.end || v.end === 0;
      const pausedZero = !v.paused || v.paused === 0;
      return endZero && pausedZero;
    } catch { return false; }
  }, key);
  assert("fixture focus timer zeroed after delete", cleared === true, String(cleared));
}

async function cleanup() {
  const ids = [].concat(fixture.petId ? [fixture.petId] : []);
  if (fixture.jobIds.length) {
    // Jobs are keyed by explicit id only; also try input sourceJobId scoping.
    try { await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: fixture.jobIds } } }); } catch { /* ignore */ }
  }
  if (fixture.petId) {
    try { await prisma.petPocketTwin.deleteMany({ where: { petId: fixture.petId } }); } catch { /* ignore */ }
    try { await prisma.managedRecordState.deleteMany({ where: { resource: "pets", recordId: fixture.petId } }); } catch { /* ignore */ }
    try {
      const targetIds = [fixture.petId].concat(fixture.jobIds);
      await prisma.adminActionLog.deleteMany({ where: { targetId: { in: targetIds } } });
    } catch { /* ignore */ }
    try { await prisma.petCaretaker.deleteMany({ where: { petId: fixture.petId } }); } catch { /* ignore */ }
    try { await prisma.pet.deleteMany({ where: { id: { in: ids } } }); } catch { /* ignore */ }
  }
}

function writeResult() {
  const file = path.join(OUT_DIR, "result.json");
  const safe = { ...result, admin: { hasUser: !!ADMIN_USER, hasPass: !!ADMIN_PASS } };
  fs.writeFileSync(file, JSON.stringify(safe, null, 2));
  return file;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: BASE });
  const adminPage = await adminCtx.newPage();
  const pageErrors = [];
  adminPage.on("pageerror", (e) => pageErrors.push(e.message));

  const demo = await runStep("resolve demo user A", () => resolveDemoA());
  const petId = await runStep("create fixture pet", () => createFixturePet(fixture.ownerId));
  result.created.petId = petId; result.created.petName = PET_NAME;
  await runStep("admin API login", () => adminApiLogin(adminPage));

  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: BASE });
  const mobilePage = await mobileCtx.newPage();
  mobilePage.on("pageerror", (e) => pageErrors.push(e.message));
  try {
    await runStep("owner login (mobile)", () => ownerLogin(mobileCtx, demo.phone));
    await runStep("pocket init + GET", () => initAndGetPocket(mobileCtx, petId));
    await runStep("open real pocket page", async () => {
      await mobilePage.goto(`${BASE}/mobile/pocket?petId=${encodeURIComponent(petId)}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await mobilePage.getByRole("combobox", { name: "选择口袋空间的宠物" }).waitFor({ state: "visible", timeout: 30000 });
      assert("pocket pet select shows fixture pet", (await mobilePage.getByRole("combobox", { name: "选择口袋空间的宠物" }).inputValue()) === petId, petId);
      await shot(mobilePage, "01-pocket-before-delete");
    });
    await runStep("seed focus timer", () => focusTimerCleared(mobilePage, petId));
    const jobId = await runStep("admin soft delete pet", () => deleteViaAdmin(adminPage, petId));
    result.created.deleteJobId = jobId;
    await runStep("dispatch focus + removed panel", async () => {
      await dispatchFocus(mobilePage);
      await assertRemovedPanelVisible(mobilePage);
      await shot(mobilePage, "02-pocket-removed");
    });
    await runStep("owner /api/pets excludes pet", () => ownerPetsExclude(mobileCtx, petId));
    await runStep("focus timer zeroed", () => assertFocusCleared(mobilePage, petId));
    const realErrors = pageErrors.filter((m) => !/hmr|Fast Refresh|hot reload/i.test(m));
    assert("JSpageerror empty", realErrors.length === 0, realErrors.join(" | ").slice(0, 240));
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.errors.push({ step: currentStep, message: err && err.message ? err.message : String(err) });
    try { await shot(mobilePage, "failure"); } catch { /* ignore */ }
    process.stderr.write(`\nSMOKE FAILED at step: ${currentStep}\n${err && err.stack ? err.stack : err}\n`);
  } finally {
    try { await mobileCtx.close(); } catch { /* ignore */ }
    await cleanup().catch(() => undefined);
    try { writeResult(); } catch { /* ignore */ }
    try { await adminCtx.close(); } catch { /* ignore */ }
    try { await browser.close(); } catch { /* ignore */ }
    try { await prisma.$disconnect(); } catch { /* ignore */ }
  }
  result.finishedAt = new Date().toISOString();
}

main().then(() => { process.exit(result.ok ? 0 : 1); }).catch(async (err) => {
  process.stderr.write(`UNEXPECTED: ${err && err.stack ? err.stack : err}\n`);
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
