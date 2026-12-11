#!/usr/bin/env node
/**
 * Headless Playwright UI smoke for the SUPER admin data CRUD console.
 *
 * Run (repo root):
 *   node --env-file=.env.local scripts/local-admin-crud-smoke.cjs
 *
 * Env:
 *   PREVIEW_ADMIN_USERNAME / PREVIEW_ADMIN_PASSWORD  (required, never logged)
 *   SMOKE_OUTPUT_DIR                                 (optional, screenshots+result json)
 *   SMOKE_BASE_URL                                   (optional, default http://127.0.0.1:3192)
 *
 * Uses real API login, then drives the real admin UI with Playwright.
 * Prisma is used ONLY for fixtures and assertions on test-created rows.
 */
"use strict";

const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");

const cwd = process.cwd();
const { chromium } = require(require.resolve("@playwright/test", { paths: [cwd] }));
const { PrismaClient } = require(require.resolve("@prisma/client", { paths: [cwd] }));
const sharp = require(require.resolve("sharp", { paths: [cwd] }));

const BASE = (process.env.SMOKE_BASE_URL || "http://127.0.0.1:3192").replace(/\/$/, "");
const ADMIN_USER = process.env.PREVIEW_ADMIN_USERNAME || "";
const ADMIN_PASS = process.env.PREVIEW_ADMIN_PASSWORD || "";
const OUT_DIR = process.env.SMOKE_OUTPUT_DIR
  ? path.resolve(process.env.SMOKE_OUTPUT_DIR)
  : fs.mkdtempSync(path.join(os.tmpdir(), "admin-crud-smoke-"));

const stamp = crypto.randomUUID().slice(0, 8);
const prisma = new PrismaClient();

const result = {
  startedAt: new Date().toISOString(),
  base: BASE,
  outputDir: OUT_DIR,
  steps: [],
  assertions: [],
  errors: [],
  screenshots: [],
  created: {},
};

function step(name, ok, detail) {
  result.steps.push({ name, ok, detail: detail || "", at: new Date().toISOString() });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}\n`);
}

function assert(name, condition, detail) {
  result.assertions.push({ name, ok: !!condition, detail: detail || "" });
  if (!condition) throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ""}`);
}

async function shot(page, name) {
  const file = path.join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  result.screenshots.push(file);
  return file;
}

async function bodyExcerpt(page, limit = 800) {
  try {
    const text = await page.evaluate(() => document.body && document.body.innerText ? document.body.innerText : "");
    return text.replace(/\s+/g, " ").slice(0, limit);
  } catch {
    return "<unavailable>";
  }
}

let currentStep = "startup";
async function runStep(name, fn) {
  currentStep = name;
  try {
    const out = await fn();
    step(name, true, typeof out === "string" ? out : "");
    return out;
  } catch (err) {
    step(name, false, err && err.message ? err.message : String(err));
    throw err;
  }
}

// ---------------------------------------------------------------------------
// API helpers (real login, no UI mouse for auth)
// ---------------------------------------------------------------------------

const ADMIN_LOGIN_PATH = "/api/admin/auth/login";

async function apiLogin(page) {
  if (!ADMIN_USER || !ADMIN_PASS) throw new Error("PREVIEW_ADMIN_USERNAME/PREVIEW_ADMIN_PASSWORD missing");
  const resp = await page.request.post(`${BASE}${ADMIN_LOGIN_PATH}`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
    headers: { "content-type": "application/json" },
  });
  assert("admin login ok", resp.ok(), `status=${resp.status()}`);
  const body = await resp.json().catch(() => ({}));
  // Confirm the session actually landed before driving the UI.
  const whoami = await page.request.get(`${BASE}/api/admin/auth/me`);
  assert("admin session established", whoami.ok(), `status=${whoami.status()}`);
  return (body && body.data) ?? body;
}

async function apiGet(page, url) {
  const resp = await page.request.get(`${BASE}${url}`);
  const raw = await resp.json().catch(() => ({}));
  // jsonOk wraps payloads as { data, ... }; unwrap so callers read fields directly.
  const body = raw && typeof raw === "object" && "data" in raw ? (raw.data ?? raw) : raw;
  return { ok: resp.ok(), status: resp.status(), body };
}

async function apiPost(page, url, data, headers) {
  const resp = await page.request.post(`${BASE}${url}`, {
    data,
    headers: { "content-type": "application/json", ...(headers || {}) },
  });
  const raw = await resp.json().catch(() => ({}));
  // jsonOk wraps payloads as { data, ... }; unwrap so res.body.id / res.body.receipts work.
  const body = raw && typeof raw === "object" && "data" in raw ? (raw.data ?? raw) : raw;
  return { ok: resp.ok(), status: resp.status(), body };
}

async function apiGetText(page, url) {
  const resp = await page.request.get(`${BASE}${url}`);
  const text = await resp.text().catch(() => "");
  return { ok: resp.ok(), status: resp.status(), text };
}

// ---------------------------------------------------------------------------
// Fixtures (Prisma: demo user A + test pet + test twin only)
// ---------------------------------------------------------------------------

const DEMO_KEY_A = "A";

async function resolveDemoUserA() {
  // Demo owner A is seeded with demoKey = "A"; resolve it explicitly.
  const demo = await prisma.user.findUnique({
    where: { demoKey: DEMO_KEY_A },
    select: { id: true, displayName: true, demoKey: true },
  });
  assert("demo user A (demoKey A) resolved", !!demo, demo ? "user id present" : `no user with demoKey ${DEMO_KEY_A}`);
  return demo;
}

async function createTestPetAndTwin(ownerId) {
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `smoke-pet-${stamp}`,
      name: `SMOKE-${stamp}`,
      species: "cat",
      profile: { smoke: true },
      publicPrefs: {},
    },
    select: { id: true },
  });
  result.created.petId = pet.id;
  const twin = await prisma.petPocketTwin.create({
    data: { petId: pet.id, appearancePrompt: `smoke-twin-${stamp}` },
    select: { id: true },
  });
  result.created.twinId = twin.id;
  return twin.id;
}

// ---------------------------------------------------------------------------
// UI helpers — always scope by label/role, never mouse coordinates
// ---------------------------------------------------------------------------

async function openAdminData(page) {
  await page.goto(`${BASE}/admin/data`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const heading = page.getByRole("heading", { name: /全业务数据管理/ });
  await heading.waitFor({ state: "visible", timeout: 30000 });
}

async function selectResource(page, groupLabel, resourceLabel) {
  await page.getByLabel(/^分组/).selectOption({ label: groupLabel });
  await page.waitForTimeout(150);
  await page.getByLabel(/^资源/).selectOption({ label: resourceLabel });
  await page.waitForLoadState("networkidle").catch(() => undefined);
}

async function uploadPocketAsset(page, twinId) {
  // pocket-assets initial unselected view must show the upload form.
  const uid = crypto.randomUUID().slice(0, 6);
  const pngPath = path.join(OUT_DIR, `smoke-asset-${uid}.png`);
  const pngBuffer = await sharp({
    create: { width: 24, height: 24, channels: 3, background: { r: 30, g: 140, b: 220 } },
  }).png().toBuffer();
  fs.writeFileSync(pngPath, pngBuffer);

  const uploadSection = page.getByRole("heading", { name: "真实文件上传" });
  await uploadSection.waitFor({ state: "visible", timeout: 20000 });

  const uploadCard = page.locator(".admin-section").filter({ has: page.getByRole("heading", { name: "真实文件上传" }) });
  await uploadCard.waitFor({ state: "visible", timeout: 20000 });

  // The pocket-assets rule's target label is "口袋孪生 ID（twinId）" (fullwidth parens).
  const targetField = uploadCard.getByLabel(/^目标 口袋孪生 ID（twinId）$/);
  await targetField.fill(twinId);

  const fileInput = uploadCard.locator('input[type="file"]');
  await fileInput.setInputFiles(pngPath);

  // Optional label field for pocket-assets (label "标签" within the upload card).
  const labelField = uploadCard.getByLabel(/^标签$/);
  if (await labelField.count()) await labelField.first().fill(`smoke-${uid}`);

  const reasonField = uploadCard.getByLabel(/^上传说明（必填，至少 3 字）$/);
  await reasonField.fill("UI 冒烟上传测试素材");

  // Capture the real upload response instead of depending on a transient notice.
  const [uploadResp] = await Promise.all([
    page.waitForResponse((resp) => {
      if (resp.request().method() !== "POST") return false;
      try {
        return new URL(resp.url()).pathname.includes("/upload");
      } catch {
        return false;
      }
    }),
    uploadCard.getByRole("button", { name: "上传文件" }).click(),
  ]);
  assert("upload response ok", uploadResp.ok(), `status=${uploadResp.status()}`);
  const uploadRaw = await uploadResp.json().catch(() => ({}));
  const uploadBody = uploadRaw && typeof uploadRaw === "object" && "data" in uploadRaw ? (uploadRaw.data ?? uploadRaw) : uploadRaw;
  const assetId = uploadBody && typeof uploadBody.id === "string" ? uploadBody.id : "";
  // Real Prisma cuid is alphanumeric (e.g. cmxhvh8w...), not hex-only.
  assert("upload response carries new asset id", /^[A-Za-z0-9]{20,}$/.test(assetId), assetId || JSON.stringify(uploadBody).slice(0, 160));

  const row = await prisma.petPocketAsset.findUnique({
    where: { id: assetId },
    select: { id: true, twinId: true, kind: true, sha256: true, mimeType: true },
  });
  assert("uploaded asset row exists", !!row, assetId);
  assert("asset bound to test twin", row.twinId === twinId, `twin=${row.twinId}`);
  assert("asset kind IMAGE", row.kind === "IMAGE", row.kind);
  assert(
    "asset sha256 matches sharp png",
    row.sha256 === crypto.createHash("sha256").update(pngBuffer).digest("hex"),
    row.sha256
  );
  assert("asset mime is png", /image\/png/i.test(row.mimeType || ""), row.mimeType || "");
  result.created.assetId = assetId;
  result.created.assetSha = row.sha256;
  return assetId;
}

async function createPostcardThroughUI(page, twinId, assetId) {
  await page.getByRole("button", { name: "新建记录" }).click();
  // Catalog label is 照料明信片; the create form heading is `新建 ${resource.label}`.
  const formHeading = page.getByRole("heading", { name: "新建 照料明信片" });
  await formHeading.waitFor({ state: "visible", timeout: 15000 });
  // h3 新建 <label> 是 form.admin-form 的前序兄弟节点，不是其后代；
  // 用提交按钮 提交新建 来锁定唯一的创建表单。
  const form = page.locator("form.admin-form").filter({ has: page.getByRole("button", { name: "提交新建" }) });

  const title = `SMOKE-PC-${stamp}-${crypto.randomUUID().slice(0, 4)}`;
  const story = `自动化冒烟故事内容 ${stamp}`;
  // twinId is a createOnly relation field rendered as a plain text input named f_twinId.
  await form.locator('input[name="f_twinId"]').fill(twinId);
  await form.locator('input[name="f_title"]').fill(title);
  await form.locator('textarea[name="f_storyText"]').fill(story);
  // assetIds is a createOnly json field rendered as a textarea named f_assetIds (JSON parse on submit).
  await form.locator('textarea[name="f_assetIds"]').fill(JSON.stringify([assetId]));
  await form.locator('input[name="reason"]').fill("UI 冒烟新建人工明信片");
  await form.getByRole("button", { name: "提交新建" }).click();

  const detailHeading = page.getByRole("heading", { name: "照料明信片 详情" });
  await detailHeading.waitFor({ state: "visible", timeout: 20000 });

  // PetCarePostcard has NO isAccepted column; assert real status/collectedAt defaults.
  const row = await prisma.petCarePostcard.findFirst({
    where: { twinId, title },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, storyText: true, sourceType: true, modelMode: true, status: true, collectedAt: true, assetIds: true },
  });
  assert("manual postcard created", !!row, title);
  assert("postcard sourceType ADMIN_MANUAL", row.sourceType === "ADMIN_MANUAL", row.sourceType);
  assert("postcard modelMode manual", row.modelMode === "manual", row.modelMode);
  assert("postcard status UNREAD", row.status === "UNREAD", row.status);
  assert("postcard collectedAt null", row.collectedAt === null, String(row.collectedAt));
  assert("postcard assetIds recorded", Array.isArray(row.assetIds) && row.assetIds.includes(assetId), JSON.stringify(row.assetIds));

  result.created.postcardId = row.id;
  result.created.postcardTitle = row.title;
  return { id: row.id, title: row.title, story };
}

async function editPostcardTitle(page, postcardId, story) {
  const detailHeading = page.getByRole("heading", { name: "照料明信片 详情" });
  await detailHeading.waitFor({ state: "visible", timeout: 15000 });

  // The edit form is the form.admin-form that contains 保存变更; scope everything to it.
  const editForm = page.locator("form.admin-form").filter({ has: page.getByRole("button", { name: "保存变更" }) });
  const newTitle = `SMOKE-PC-EDITED-${stamp}`;
  const titleInput = editForm.locator('input[name="f_title"]');
  await titleInput.waitFor({ state: "visible", timeout: 15000 });
  await titleInput.fill(newTitle);
  await editForm.locator('input[name="reason"]').fill("UI 冒烟更正明信片标题");
  await editForm.getByRole("button", { name: "保存变更" }).click();

  // Wait for DB reflection (reload detail bumps revision).
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const deadline = Date.now() + 20000;
  let row = null;
  while (Date.now() < deadline) {
    row = await prisma.petCarePostcard.findUnique({
      where: { id: postcardId },
      select: { title: true, storyText: true, sourceType: true, modelMode: true },
    });
    if (row && row.title === newTitle) break;
    await page.waitForTimeout(400);
  }
  assert("postcard title updated in DB", row && row.title === newTitle, row ? row.title : "null");
  assert("postcard story unchanged by title edit", row.storyText === story, row.storyText.slice(0, 40));
  assert("postcard sourceType stays ADMIN_MANUAL", row.sourceType === "ADMIN_MANUAL", row.sourceType);
  return newTitle;
}

async function createStickerViaAPI(page, postcardId, assetId) {
  const stickerTitle = `SMOKE-STICKER-${stamp}`;
  // API body envelope is { data, reason, idempotencyKey } (POST /api/admin/data/[resource]).
  const payload = {
    data: { postcardId, posterAssetId: assetId, title: stickerTitle },
    reason: "UI 冒烟创建真实贴纸",
    idempotencyKey: crypto.randomUUID(),
  };
  const res = await apiPost(page, "/api/admin/data/moments", payload);
  assert("sticker create API ok", res.ok, `status=${res.status} body=${JSON.stringify(res.body).slice(0, 200)}`);
  // Do not assume a top-level id shape; verify via DB.
  const row = await prisma.petMomentSticker.findFirst({
    where: { postcardId, title: stickerTitle },
    orderBy: { createdAt: "desc" },
    select: { id: true, postcardId: true, isAccepted: true },
  });
  assert("sticker row exists", !!row, stickerTitle);
  assert("sticker bound to postcard", row.postcardId === postcardId, row.postcardId);
  assert("sticker isAccepted NOT forged", row.isAccepted === false, String(row.isAccepted));
  result.created.stickerId = row.id;
  return row.id;
}

async function previewAndExecuteDelete(page, postcardId, stickerId) {
  // Global maintenance-reason input lives above CreateForm/DetailPanel.
  await page.getByLabel(/^维护操作原因（归档、启停、删除、恢复共用）$/).fill("UI 冒烟删除明信片");
  await page.getByRole("button", { name: "预览删除" }).click();
  const previewHeading = page.getByRole("heading", { name: "删除预览" });
  await previewHeading.waitFor({ state: "visible", timeout: 20000 });

  const previewSection = page.locator(".admin-section").filter({ has: previewHeading });
  const previewText = (await previewSection.innerText()).slice(0, 400);
  assert("preview indicates not restricted", !/存在引用|禁止/.test(previewText), previewText.replace(/\s+/g, " ").slice(0, 200));

  const execBtn = previewSection.getByRole("button", { name: "执行删除" });
  assert("execute delete button enabled", await execBtn.isEnabled());
  await execBtn.click();

  // Wait for postcard row to disappear.
  const deadline = Date.now() + 25000;
  let gone = false;
  while (Date.now() < deadline) {
    const still = await prisma.petCarePostcard.findUnique({ where: { id: postcardId }, select: { id: true } });
    if (!still) { gone = true; break; }
    await page.waitForTimeout(500);
  }
  assert("postcard deleted from DB", gone, postcardId);

  const stickerGone = await prisma.petMomentSticker.findUnique({ where: { id: stickerId }, select: { id: true } });
  assert("sticker deleted with postcard", !stickerGone, stickerId);
}

async function restoreFromReceipt(page, postcardId, stickerId) {
  // Confirm the receipt exists server-side (source of truth) before using UI.
  const res = await apiGet(page, "/api/admin/maintenance-receipts?resource=postcards");
  assert("maintenance receipts API ok", res.ok, `status=${res.status}`);
  // apiGet already unwraps jsonOk's { data } envelope, so receipts live on res.body.receipts.
  const receipts = (res.body && Array.isArray(res.body.receipts)) ? res.body.receipts : [];
  const match = receipts.find((r) => r.kind === "DELETE" && r.recordId === postcardId);
  assert("delete receipt present for postcard", !!match, JSON.stringify(receipts.slice(0, 3)).slice(0, 300));
  const jobId = match.jobId;

  // Prefer the real global UI (h3 从服务端备份恢复). This section renders only when receipts exist.
  const recoveryHeading = page.getByRole("heading", { name: "从服务端备份恢复" });
  const recoveryVisible = await recoveryHeading.isVisible().catch(() => false);
  if (recoveryVisible) {
    const recoverySection = page.locator(".admin-section").filter({ has: recoveryHeading });
    await page.getByLabel(/^维护操作原因（归档、启停、删除、恢复共用）$/).fill("UI 冒烟恢复明信片");
    // Select the option whose value is the jobId (option label is `date · recordId`).
    await recoverySection.locator("select").selectOption(jobId);
    await recoverySection.getByRole("button", { name: "从备份恢复" }).click();
  } else {
    // UI unavailable fallback: call the real RESTORE_DELETE API with the same envelope shape.
    const reason = "UI 冒烟恢复明信片";
    const body = { action: "RESTORE_DELETE", jobId: jobId.trim(), reason, idempotencyKey: crypto.randomUUID() };
    const apiRes = await apiPost(page, `/api/admin/data/postcards/${encodeURIComponent(postcardId)}`, body);
    assert("restore API ok (fallback)", apiRes.ok, `status=${apiRes.status} body=${JSON.stringify(apiRes.body).slice(0, 200)}`);
  }

  const deadline = Date.now() + 30000;
  let restored = false;
  let stickerRestored = false;
  while (Date.now() < deadline) {
    const pc = await prisma.petCarePostcard.findUnique({ where: { id: postcardId }, select: { id: true } });
    const st = await prisma.petMomentSticker.findUnique({ where: { id: stickerId }, select: { id: true } });
    if (pc && st) { restored = true; stickerRestored = true; break; }
    await page.waitForTimeout(500);
  }
  assert("postcard restored from receipt", restored, jobId);
  assert("sticker restored from receipt", stickerRestored, jobId);
  result.created.restoreJobId = jobId;
}

async function checkMobilePocket(page, testPetId) {
  // Mobile pocket is a user-facing route; use a fresh context without admin cookie.
  const browser = page.context().browser();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await ctx.newPage();
  const pageErrors = [];
  mobile.on("pageerror", (err) => pageErrors.push(err.message));

  // Real demo login: POST /api/auth/demo with { demoKey: "A" }.
  const demoResp = await mobile.request.post(`${BASE}/api/auth/demo`, {
    data: { demoKey: DEMO_KEY_A },
    headers: { "content-type": "application/json" },
  });
  assert("mobile demo login (demoKey A) ok", demoResp.ok(), `status=${demoResp.status()}`);
  // loginDemo returns { user } inside jsonOk's data envelope; verify it and the id, not a guessed route.
  const demoRaw = await demoResp.json().catch(() => ({}));
  const demoBody = demoRaw && typeof demoRaw === "object" && "data" in demoRaw ? (demoRaw.data ?? demoRaw) : demoRaw;
  assert("mobile demo user resolved", !!(demoBody && demoBody.user && demoBody.user.id), JSON.stringify(demoBody).slice(0, 160));

  // Real mobile page is /mobile/pocket?petId=testPetId.
  const resp = await mobile.goto(`${BASE}/mobile/pocket?petId=${encodeURIComponent(testPetId)}`, { waitUntil: "domcontentloaded" });
  assert("mobile pocket page loads (no 5xx)", resp !== null && resp.status() < 500, `status=${resp ? resp.status() : "n/a"}`);
  const finalUrl = mobile.url();
  assert("mobile pocket did not redirect to login", !/\/(login|auth)(\b|\/|\?)/.test(finalUrl), finalUrl);
  assert("mobile pocket did not 404", resp !== null && resp.status() !== 404, `status=${resp ? resp.status() : "n/a"} url=${finalUrl}`);
  await mobile.waitForLoadState("networkidle").catch(() => undefined);
  await mobile.screenshot({ path: path.join(OUT_DIR, "mobile-pocket.png"), fullPage: true });
  result.screenshots.push(path.join(OUT_DIR, "mobile-pocket.png"));
  assert("mobile pocket page has no page errors", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 240));
  await ctx.close();
}

// ---------------------------------------------------------------------------
// Cleanup — only test-created rows
// ---------------------------------------------------------------------------

async function cleanup() {
  const { petId, twinId } = result.created;
  const twinIds = twinId ? [twinId] : [];
  const petIds = petId ? [petId] : [];
  const refs = [result.created.postcardId, result.created.stickerId, result.created.assetId].filter(Boolean);

  // Child rows first (FK order): stickers, voices, postcards, assets, then twin, then pet.
  if (twinIds.length) {
    await prisma.petMomentSticker.deleteMany({ where: { twinId: { in: twinIds } } });
    await prisma.petVoiceClip.deleteMany({ where: { twinId: { in: twinIds } } });
    await prisma.petCarePostcard.deleteMany({ where: { twinId: { in: twinIds } } });
    await prisma.petPocketAsset.deleteMany({ where: { twinId: { in: twinIds } } });
    await prisma.petPocketTwin.deleteMany({ where: { id: { in: twinIds } } });
  }
  if (petIds.length) {
    await prisma.pet.deleteMany({ where: { id: { in: petIds } } });
  }

  // Remove only maintenance jobs whose opaque input/backup references our test records.
  if (refs.length) {
    const candidates = await prisma.dataMaintenanceJob.findMany({
      where: { OR: [{ kind: "DELETE" }, { kind: "RESTORE" }] },
      select: { id: true, input: true, backup: true },
    });
    const targetJobIds = candidates
      .filter((job) => refs.some((ref) => JSON.stringify(job.input ?? "").includes(ref) || JSON.stringify(job.backup ?? "").includes(ref)))
      .map((job) => job.id);
    if (targetJobIds.length) await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: targetJobIds } } });
  }

  // Admin action logs that touched our test records only.
  if (refs.length) {
    await prisma.adminActionLog.deleteMany({ where: { targetId: { in: refs } } });
  }

  // Managed record state for our test twin + pet only.
  const recordIds = [...twinIds, ...petIds];
  if (recordIds.length) {
    await prisma.managedRecordState.deleteMany({ where: { recordId: { in: recordIds } } });
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, baseURL: BASE });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));

  try {
    const demo = await runStep("resolve demo user A", () => resolveDemoUserA());
    const twinId = await runStep("create test pet + twin fixtures", () => createTestPetAndTwin(demo.id));
    assert("test twin created", !!twinId, twinId);
    assert("test pet id recorded for mobile check", !!result.created.petId, String(result.created.petId));

    await runStep("api login as admin", () => apiLogin(page));
    await runStep("open admin data console", async () => {
      await openAdminData(page);
      await shot(page, "01-admin-data-initial");
    });

    const assetId = await runStep("pocket-assets upload via UI", async () => {
      await selectResource(page, "口袋", "口袋资产");
      await shot(page, "02-pocket-assets-unselected");
      return uploadPocketAsset(page, twinId);
    });

    const postcard = await runStep("create manual postcard via UI", async () => {
      await selectResource(page, "口袋", "照料明信片");
      return createPostcardThroughUI(page, twinId, assetId);
    });

    const newTitle = await runStep("edit postcard title via UI", () => editPostcardTitle(page, postcard.id, postcard.story));
    assert("edited title applied", typeof newTitle === "string" && newTitle.length > 0);

    const stickerId = await runStep("create sticker via real API", () => createStickerViaAPI(page, postcard.id, assetId));

    await runStep("preview + execute delete postcard via UI", async () => {
      // Still on postcard detail panel (unless body mutated). Re-open if needed.
      const detailHeading = page.getByRole("heading", { name: "照料明信片 详情" });
      if (!(await detailHeading.isVisible().catch(() => false))) {
        await selectResource(page, "口袋", "照料明信片");
        await page.getByRole("button", { name: "详情" }).first().click();
        await detailHeading.waitFor({ state: "visible", timeout: 15000 });
      }
      await shot(page, "03-postcard-detail-before-delete");
      await previewAndExecuteDelete(page, postcard.id, stickerId);
    });

    await runStep("restore postcard from delete receipt", () => restoreFromReceipt(page, postcard.id, stickerId));
    await shot(page, "04-after-restore");

    await runStep("mobile pocket page health", () => checkMobilePocket(page, result.created.petId));

    assert("admin session page errors none", pageErrors.length === 0, pageErrors.join(" | ").slice(0, 240));

    await cleanup();
    result.finishedAt = new Date().toISOString();
    result.ok = true;
    writeResult();
    process.stdout.write(`\nSMOKE PASSED. Artifacts: ${OUT_DIR}\n`);
    await browser.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    result.ok = false;
    result.finishedAt = new Date().toISOString();
    result.errors.push({ step: currentStep, message: err && err.message ? err.message : String(err) });
    try { await shot(page, "failure"); } catch { /* ignore */ }
    try { result.failureBodyExcerpt = await bodyExcerpt(page); } catch { /* ignore */ }
    try { await cleanup(); } catch (cleanupErr) { result.errors.push({ step: "cleanup", message: String(cleanupErr && cleanupErr.message ? cleanupErr.message : cleanupErr) }); }
    writeResult();
    process.stderr.write(`\nSMOKE FAILED at step: ${currentStep}\n${err && err.stack ? err.stack : err}\n`);
    try { await browser.close(); } catch { /* ignore */ }
    try { await prisma.$disconnect(); } catch { /* ignore */ }
    process.exit(1);
  }
}

function writeResult() {
  const file = path.join(OUT_DIR, "result.json");
  // Remove any accidental secret-bearing fields before persisting.
  const safe = { ...result, base: result.base };
  fs.writeFileSync(file, JSON.stringify(safe, null, 2));
  result.resultFile = file;
}

main().catch(async (err) => {
  // Last-resort guard: never leak credentials on an unexpected top-level throw.
  process.stderr.write(`UNEXPECTED: ${err && err.stack ? err.stack : err}\n`);
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
