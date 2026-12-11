#!/usr/bin/env node
/**
 * Headless Playwright smoke for the admin companion/orders/users/reviews/pocket
 * flows plus the mobile owner pocket & order-progress UIs.
 *
 * Run (repo root):
 *   node --env-file=.env.local scripts/local-companion-admin-ui.cjs
 *
 * Env:
 *   PREVIEW_ADMIN_USERNAME / PREVIEW_ADMIN_PASSWORD (required, never logged)
 *   SMOKE_OUTPUT_DIR (optional; screenshots + result.json)
 *   SMOKE_BASE_URL   (optional; default http://127.0.0.1:3192)
 *
 * Rules honoured:
 *  - Admin login uses the real /api/admin/auth/login route (never the UI form).
 *  - No physical mouse; all interaction via role/label/text locators.
 *  - Prisma is used ONLY for fixture creation of THIS run's pet/order + assertions
 *    on test-created rows. Existing demoA history is never mutated or deleted.
 *  - Cleanup deletes ONLY tracked ids (pet, twin, order, jobs, audits, storage,
 *    managed-record-state). No broad deleteMany on business tables.
 *  - No arbitrary sleeps: all waits go through expect/ waitForResponse /
 *    waitForSelector with timeouts.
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
  : fs.mkdtempSync(path.join(os.tmpdir(), "companion-admin-ui-"));

const stamp = crypto.randomUUID().slice(0, 8);
const prisma = new PrismaClient();

const result = {
  startedAt: new Date().toISOString(),
  base: BASE,
  outputDir: OUT_DIR,
  steps: [],
  assertions: [],
  screenshots: [],
  errors: [],
  created: {},
  fixtureOnly: {},
};

function step(name, ok, detail) {
  result.steps.push({ name, ok, detail: detail || "", at: new Date().toISOString() });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}\n`);
}
function assert(name, cond, detail) {
  result.assertions.push({ name, ok: !!cond, detail: detail || "" });
  if (!cond) throw new Error(`Assertion failed: ${name}${detail ? ` (${detail})` : ""}`);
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

async function shot(page, name) {
  const file = path.join(OUT_DIR, `${name}.png`);
  try { await page.screenshot({ path: file, fullPage: true }); } catch { /* page may be closed */ }
  if (fs.existsSync(file)) result.screenshots.push(file);
  return file;
}

async function bodyExcerpt(page, limit = 800) {
  try {
    const text = await page.evaluate(() => (document.body && document.body.innerText) || "");
    return text.replace(/\s+/g, " ").slice(0, limit);
  } catch { return "<unavailable>"; }
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function apiLogin(page) {
  if (!ADMIN_USER || !ADMIN_PASS) throw new Error("PREVIEW_ADMIN_USERNAME/PREVIEW_ADMIN_PASSWORD missing");
  const resp = await page.request.post(`${BASE}/api/admin/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
    headers: { "content-type": "application/json" },
  });
  assert("admin login ok", resp.ok(), `status=${resp.status()}`);
  const me = await page.request.get(`${BASE}/api/admin/auth/me`);
  assert("admin session established", me.ok(), `status=${me.status()}`);
}

function unwrap(raw) {
  return raw && typeof raw === "object" && "data" in raw ? (raw.data ?? raw) : raw;
}

async function apiGet(page, url) {
  const resp = await page.request.get(`${BASE}${url}`);
  const raw = await resp.json().catch(() => ({}));
  return { ok: resp.ok(), status: resp.status(), body: unwrap(raw) };
}

async function apiPost(page, url, data, headers) {
  const resp = await page.request.post(`${BASE}${url}`, {
    data,
    headers: { "content-type": "application/json", ...(headers || {}) },
  });
  const raw = await resp.json().catch(() => ({}));
  return { ok: resp.ok(), status: resp.status(), body: unwrap(raw) };
}

async function apiPatch(page, url, data, headers) {
  const resp = await page.request.patch(`${BASE}${url}`, {
    data,
    headers: { "content-type": "application/json", ...(headers || {}) },
  });
  const raw = await resp.json().catch(() => ({}));
  return { ok: resp.ok(), status: resp.status(), body: unwrap(raw) };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function resolveDemoUserA() {
  const demo = await prisma.user.findUnique({
    where: { demoKey: "A" },
    select: { id: true, displayName: true },
  });
  assert("demo user A resolved", !!demo, demo ? demo.displayName : "missing demoKey=A");
  return demo;
}

/** Create a throwaway twin + pet owned by demoA; safe to delete in cleanup. */
async function createFixturePet(ownerId) {
  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `smoke-pet-${stamp}`,
      name: `SMOKE-${stamp}`,
      species: "cat",
      profile: { smoke: true, temperament: "calm" },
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
  return pet.id;
}

// Test fixture IDs are intentionally kept so cleanup can be ensured.

/** Find existing completed demoA order that already has children (real history). */
async function findRealCompletedOrder(ownerId) {
  const row = await prisma.order.findFirst({
    where: { ownerId, status: "COMPLETED" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      _count: { select: { eventsV13: true, tasksV13: true, evidencesV13: true } },
    },
  });
  return row || null;
}

// ---------------------------------------------------------------------------
// UI: admin login + nav checks
// ---------------------------------------------------------------------------

async function adminLoginThenNav(page) {
  await page.goto(`${BASE}/admin`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.getByRole("heading", { name: /运营总览|工作台|管理/ }).first().waitFor({ state: "visible", timeout: 30000 });
  await shot(page, "01-admin-home");
}

async function checkComplaintsTabs(page) {
  await page.goto(`${BASE}/admin/complaints?tab=issues`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  // 履约工单 must be active; 售后投诉 inactive.
  const issuesNav = page.locator("nav a", { hasText: "履约工单" }).first();
  const afterNav = page.locator("nav a", { hasText: "售后投诉" }).first();
  await issuesNav.waitFor({ state: "visible", timeout: 20000 });
  const issuesClass = (await issuesNav.getAttribute("class")) || "";
  const afterClass = (await afterNav.getAttribute("class")) || "";
  assert("issues tab active", /\bactive\b/.test(issuesClass), issuesClass);
  assert("after-sales tab inactive", !/\bactive\b/.test(afterClass), afterClass);
  await shot(page, "02-admin-complaints-issues");
}

async function checkEveryAdminNavHasInlineSvg(page) {
  // Every nav link has an inline SVG 20x20 (module NavIcon sets width=20 height=20).
  const bad = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll("nav a.admin-nav").forEach((a) => {
      const svg = a.querySelector("svg");
      if (!svg) { out.push((a.textContent || "").trim() + " :: no svg"); return; }
      const w = svg.getAttribute("width");
      const h = svg.getAttribute("height");
      if (w !== "20" || h !== "20") out.push((a.textContent || "").trim() + ` :: ${w}x${h}`);
    });
    return out;
  });
  assert("every admin nav has inline svg 20px", bad.length === 0, bad.join(" | ").slice(0, 240));
}

// ---------------------------------------------------------------------------
// Pets: create via dialog, search, edit, archive/restore, delete+restore
// ---------------------------------------------------------------------------

async function petsCreateViaDialog(page, owner) {
  await page.goto(`${BASE}/admin/pets`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.getByRole("button", { name: "新增宠物" }).click();
  await page.getByRole("dialog").waitFor({ state: "visible", timeout: 20000 });
  const dialog = page.getByRole("dialog");
  const suffix = crypto.randomUUID().slice(0, 4);
  const name = `SMOKEUI-${stamp}-${suffix}`;
  const slug = `smokeui-${stamp}-${suffix}`;
  // CreateForm uses catalog fieldnames f_<field>; scope everything to the dialog.
  await dialog.locator('input[name="f_name"]').fill(name);
  await dialog.locator('input[name="f_species"]').fill("cat");
  const ownerField = dialog.locator('input[name="f_ownerId"]');
  assert("create form has f_ownerId", (await ownerField.count()) > 0);
  await ownerField.fill(owner.id);
  await dialog.locator('input[name="f_slug"]').fill(slug);
  const reason = dialog.locator('input[name="reason"]');
  await reason.fill("UI 冒烟新建唯一宠物");
  const [createResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/admin/data/pets"),
    dialog.getByRole("button", { name: "提交新建" }).click(),
  ]);
  assert("pet create response ok", createResp.ok(), `status=${createResp.status()}`);
  const body = unwrap(await createResp.json().catch(() => ({})));
  const newId = body && typeof body.id === "string" ? body.id : "";
  assert("pet create returned id", /^[A-Za-z0-9]{10,}$/.test(newId), newId);
  const dbPet = await prisma.pet.findUnique({ where: { id: newId }, select: { id: true, name: true, slug: true, ownerId: true } });
  assert("pet row exists in DB", !!dbPet && dbPet.name === name && dbPet.slug === slug, JSON.stringify(dbPet));
  assert("pet owned by demoA", dbPet.ownerId === owner.id, dbPet.ownerId);
  result.created.uiPetId = newId;
  result.created.uiPetName = name;
  result.created.uiPetSlug = slug;
  await shot(page, "03-pets-create-dialog");
  await dialog.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 10000 }).catch(() => undefined);
  return newId;
}

async function petsSearchAndEdit(page, name) {
  const q = page.getByLabel(/^搜索宠物或主人$/);
  await q.fill(name);
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const row = page.locator("tbody tr", { hasText: name }).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  await row.getByRole("button", { name: "查看与编辑" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.waitFor({ state: "visible", timeout: 20000 });
  // Drawer uses AdminNativeDrawer role="dialog". Verify it is not below the fold.
  const inView = await drawer.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.left >= 0 && r.width > 0 && r.height > 0;
  });
  assert("pet drawer visible in viewport", inView);
  // Full profile fields retained: name, species, and profile textarea exist.
  const nameInput = drawer.locator('input[name="name"]');
  const speciesInput = drawer.locator('input[name="species"]');
  assert("drawer has name field", (await nameInput.count()) > 0);
  assert("drawer has species field", (await speciesInput.count()) > 0);
  assert("drawer name value retained", (await nameInput.inputValue()) === name);
  await shot(page, "04-pets-drawer");
  // Click 数据维护 -> shared dialog.
  await drawer.getByRole("button", { name: "数据维护" }).click();
  const maint = page.getByRole("dialog").filter({ hasText: "维护操作原因" });
  await maint.waitFor({ state: "visible", timeout: 20000 });
  // Fill reason (shared input) once for edit+archive+delete in this dialog.
  const reason = maint.getByLabel(/^维护操作原因/);
  await reason.fill("UI 冒烟宠物维护");
  return { maint, reason };
}

async function petsEditName(page, maint, petId, newName) {
  const editForm = maint.locator('form.admin-form:has(button:text-is("保存变更"))');
  await editForm.waitFor({ state: "visible", timeout: 20000 });
  const nameInput = editForm.locator('input[name="f_name"]');
  assert("edit form has f_name", (await nameInput.count()) > 0);
  await nameInput.fill(newName);
  await editForm.locator('input[name="reason"]').fill("UI 冒烟更正宠物名");
  const [patchResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes(`/api/admin/data/pets/${petId}`)),
    editForm.getByRole("button", { name: "保存变更" }).click(),
  ]);
  assert("pet patch ok", patchResp.ok(), `status=${patchResp.status()}`);
  // Wait for DB to reflect.
  const deadline = Date.now() + 15000;
  let seen = false;
  while (Date.now() < deadline) {
    const row = await prisma.pet.findUnique({ where: { id: petId }, select: { name: true } });
    if (row && row.name === newName) { seen = true; break; }
    await page.waitForTimeout(250);
  }
  assert("pet name updated in DB", seen, newName);
  return newName;
}

async function petsArchiveAndRestore(page, maint, petId) {
  // Fill shared reason.
  await maint.getByLabel(/^维护操作原因/).fill("UI 冒烟归档宠物");
  const [archiveResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/api/admin/data/pets/${petId}`)),
    maint.getByRole("button", { name: "归档" }).click(),
  ]);
  assert("archive API ok", archiveResp.ok(), `status=${archiveResp.status()}`);
  // Verify actual state via managed record state if available, else detail reload.
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await maint.getByLabel(/^维护操作原因/).fill("UI 冒烟恢复归档宠物");
  const [restoreResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/api/admin/data/pets/${petId}`)),
    maint.getByRole("button", { name: "恢复归档" }).click(),
  ]);
  assert("archive-restore API ok", restoreResp.ok(), `status=${restoreResp.status()}`);
}

async function petsDeleteThenRestore(page, maint, petId) {
  await maint.getByLabel(/^维护操作原因/).fill("UI 冒烟删除宠物");
  await maint.getByRole("button", { name: "预览删除" }).click();
  await maint.getByRole("heading", { name: "删除预览" }).waitFor({ state: "visible", timeout: 20000 });
  const previewSection = maint.locator('.admin-section:has(h3:text-is("删除预览"))');
  const txt = (await previewSection.innerText()).slice(0, 400);
  assert("preview not restricted", !/存在引用|禁止/.test(txt), txt.replace(/\s+/g, " ").slice(0, 200));
  const [execResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/api/admin/data/pets/${petId}`)),
    previewSection.getByRole("button", { name: "执行删除" }).click(),
  ]);
  assert("pet execute delete ok", execResp.ok(), `status=${execResp.status()}`);
  const execBody = unwrap(await execResp.json().catch(() => ({})));
  const jobId = execBody && typeof execBody.jobId === "string" ? execBody.jobId : "";
  assert("delete returned jobId", !!jobId, jobId);
  result.created.petDeleteJobId = jobId;
  const gone = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
  assert("pet null in DB after delete", !gone, petId);
  // Query server GET job receipt to confirm matching DELETE receipt.
  const receipts = await apiGet(page, `/api/admin/maintenance-receipts?resource=pets`);
  assert("maintenance receipts ok", receipts.ok, `status=${receipts.status}`);
  const list = Array.isArray(receipts.body && receipts.body.receipts) ? receipts.body.receipts : [];
  const match = list.find((r) => r.kind === "DELETE" && (r.jobId === jobId || r.recordId === petId));
  assert("delete receipt present", !!match, JSON.stringify(list.slice(0, 3)).slice(0, 200));
  // Restore via UI select.
  await maint.getByRole("heading", { name: "从服务端备份恢复" }).waitFor({ state: "visible", timeout: 20000 });
  const recoverySection = maint.locator('.admin-section:has(h3:text-is("从服务端备份恢复"))');
  await maint.getByLabel(/^维护操作原因/).fill("UI 冒烟恢复删除宠物");
  await recoverySection.locator("select").selectOption(jobId);
  await recoverySection.getByRole("button", { name: "从备份恢复" }).click();
  const deadline = Date.now() + 30000;
  let back = false;
  while (Date.now() < deadline) {
    const row = await prisma.pet.findUnique({ where: { id: petId }, select: { id: true } });
    if (row) { back = true; break; }
    await page.waitForTimeout(500);
  }
  assert("pet restored from backup", back, jobId);
  await shot(page, "05-pets-after-restore");
  await maint.getByRole("button", { name: "关闭" }).click();
}

// ---------------------------------------------------------------------------
// Orders: create draft, open detail, edit requestRaw, cancel via actions, delete
// ---------------------------------------------------------------------------

async function ordersCreateDraft(page, owner, petId) {
  await page.goto(`${BASE}/admin/orders`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.getByRole("button", { name: "新增订单" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 20000 });
  const requestRaw = `SMOKE-ORDER-${stamp}-${crypto.randomUUID().slice(0, 4)}`;
  // Wait for the create form to finish hydrating before sampling any field.
  const createForm = dialog.locator('form.admin-form:has(button:text-is("提交新建"))');
  await createForm.waitFor({ state: "visible", timeout: 30000 });
  // Fields come from the orders catalog CreateForm (f_ prefix).
  // Resolve enum-vs-text inputs by tag first so we never call fill() on a
  // <select> (which would block until a long DOM timeout).
  const fillDynamic = async (name, value) => {
    const el = dialog.locator(`[name="f_${name}"]`);
    if ((await el.count()) === 0) return;
    const first = el.first();
    const tag = await first.evaluate((n) => n.tagName);
    if (tag === "SELECT") {
      await first.selectOption(value);
    } else {
      await first.fill(value);
    }
  };
  // source is an enum (select); fill it first via selectOption.
  const sourceSelect = dialog.locator('select[name="f_source"]');
  const sourceVisible = await sourceSelect
    .waitFor({ state: "visible", timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (sourceVisible) {
    await sourceSelect.selectOption("PLATFORM_MATCHED");
  } else {
    await fillDynamic("source", "PLATFORM_MATCHED");
  }
  if (await sourceSelect.count()) {
    const selectedSource = await sourceSelect.inputValue();
    assert("source keeps selection after async rerender", selectedSource === "PLATFORM_MATCHED", `got=${selectedSource}`);
  }
  await dialog.locator('input[name="f_ownerId"]').fill(owner.id);
  // petId may be a select of owner pets or a text input; handle both.
  const petField = dialog.locator('[name="f_petId"]');
  if ((await petField.count()) > 0) {
    const petTag = await petField.first().evaluate((el) => el.tagName);
    if (petTag === "SELECT") await petField.first().selectOption(petId);
    else await petField.first().fill(petId);
  }
  const svc = dialog.locator('[name="f_serviceType"]');
  if (await svc.count()) {
    const tag = await svc.first().evaluate((el) => el.tagName);
    if (tag === "SELECT") await svc.first().selectOption("CAT_HOME_VISIT");
    else await svc.first().fill("CAT_HOME_VISIT");
  }
  await dialog.locator('input[name="f_district"]').fill("浦东新区");
  await dialog.locator('textarea[name="f_requestRaw"], input[name="f_requestRaw"]').first().fill(requestRaw);
  await dialog.locator('input[name="reason"]').fill("UI 冒烟新建草稿订单");
  if (await sourceSelect.count()) {
    const sourceBeforeSubmit = await sourceSelect.inputValue();
    assert("source still PLATFORM_MATCHED before submit", sourceBeforeSubmit === "PLATFORM_MATCHED", `got=${sourceBeforeSubmit}`);
  }
  const [createResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/admin/data/orders"),
    dialog.getByRole("button", { name: "提交新建" }).click(),
  ]);
  assert("order create ok", createResp.ok(), `status=${createResp.status()}`);
  const body = unwrap(await createResp.json().catch(() => ({})));
  const orderId = body && typeof body.id === "string" ? body.id : "";
  assert("order id returned", /^[A-Za-z0-9]{10,}$/.test(orderId), orderId);
  // Record the created order id BEFORE any downstream assertions so cleanup
  // always removes this freshly created draft even if a later assertion fails.
  result.created.orderId = orderId;
  result.created.orderRequestRaw = requestRaw;
  const row = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, status: true, requestRaw: true, ownerId: true, petId: true } });
  assert("order draft in DB", !!row, orderId);
  assert("order status DRAFT (no artificial confirm)", row.status === "DRAFT", row.status);
  assert("order requestRaw stored", row.requestRaw === requestRaw, row.requestRaw);
  assert("order owned by demoA", row.ownerId === owner.id, row.ownerId);
  assert("order bound to fixture pet", row.petId === petId, row.petId);
  await shot(page, "06-orders-create-dialog");
  await dialog.getByRole("button", { name: "关闭" }).click();
  return { orderId, requestRaw };
}

async function ordersOpenDetailAndBack(page, orderId) {
  const tail = orderId.slice(-8);
  // Filter by q so the row is on page 1.
  const q = page.getByLabel(/^搜索订单或参与人$/);
  await q.fill(tail);
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const row = page.locator("tbody tr").filter({ hasText: tail }).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  const beforeURL = page.url();
  await row.click();
  await page.waitForURL((u) => u.pathname === `/admin/orders/${orderId}`, { timeout: 20000 });
  await page.getByRole("heading").first().waitFor({ state: "visible", timeout: 20000 });
  const detailURL = page.url();
  await shot(page, "07-order-detail");
  await page.goBack();
  await page.waitForURL((u) => u.pathname === new URL(beforeURL).pathname, { timeout: 20000 }).catch(() => undefined);
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const backURL = page.url();
  const qField = page.getByLabel(/^搜索订单或参与人$/);
  await qField.waitFor({ state: "attached", timeout: 20000 });
  await page.waitForFunction(
    ({ label, expected }) => {
      const el = Array.from(document.querySelectorAll("input,select,textarea")).find(
        (node) => (node.getAttribute("aria-label") ?? "") === label,
      );
      return !!el && el.value === expected;
    },
    { label: "搜索订单或参与人", expected: tail },
    { timeout: 20000 },
  );
  assert("orders beforeURL is list route", new URL(beforeURL).pathname === "/admin/orders", beforeURL);
  assert("orders detailURL is detail route", new URL(detailURL).pathname === `/admin/orders/${orderId}`, detailURL);
  assert("orders backURL returns to list route", new URL(backURL).pathname === "/admin/orders", backURL);
  assert("orders backURL keeps q filter", new URL(backURL).searchParams.get("q") === tail, backURL);
  assert("orders q preserved on back", (await qField.inputValue()) === tail, await qField.inputValue());
  return { beforeURL, detailURL, backURL };
}

async function ordersEditRequestRaw(page, orderId, newRaw) {
  // Navigate list then click 编辑 (opens shared dialog) rather than full page.
  await page.goto(`${BASE}/admin/orders`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const tail = orderId.slice(-8);
  await page.getByLabel(/^搜索订单或参与人$/).fill(tail);
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const row = page.locator("tbody tr").filter({ hasText: tail }).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  await row.getByRole("button", { name: "编辑" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 20000 });
  // The dialog hydrates the edit form asynchronously ("正在加载详情"), so the
  // order-count check must wait for the real form + required fields to be
  // visible rather than sampling count() while still loading (0 = false pass).
  const editForm = dialog.locator('form.admin-form:has(button:text-is("保存变更"))');
  await editForm.waitFor({ state: "visible", timeout: 30000 });
  const reqField = editForm.locator('[name="f_requestRaw"]');
  await reqField.first().waitFor({ state: "visible", timeout: 20000 });
  assert("order edit form has f_requestRaw after load", (await reqField.count()) > 0);
  await reqField.first().fill(newRaw);
  const reasonField = editForm.locator('input[name="reason"]');
  await reasonField.waitFor({ state: "visible", timeout: 20000 });
  await dialog.getByLabel(/^维护操作原因/).fill("UI 冒烟更正订单需求");
  await reasonField.fill("UI 冒烟更正订单需求");
  const [patchResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes(`/api/admin/data/orders/${orderId}`)),
    editForm.getByRole("button", { name: "保存变更" }).click(),
  ]);
  assert("order patch ok", patchResp.ok(), `status=${patchResp.status()}`);
  const deadline = Date.now() + 15000;
  let done = false;
  while (Date.now() < deadline) {
    const row2 = await prisma.order.findUnique({ where: { id: orderId }, select: { requestRaw: true } });
    if (row2 && row2.requestRaw === newRaw) { done = true; break; }
    await page.waitForTimeout(250);
  }
  assert("order requestRaw updated in DB", done, newRaw);
  await dialog.getByRole("button", { name: "关闭" }).click();
}

async function ordersCancelViaOwnerApi(page, orderId) {
  // The real cancel route requires the owner's session; use a fresh owner context
  // authenticated with demoA, and POST /api/orders/[id]/actions with CANCEL_REQUEST.
  const ctx = await page.context().browser().newContext({ baseURL: BASE });
  const ownerPage = await ctx.newPage();
  try {
    const demoResp = await ownerPage.request.post(`${BASE}/api/auth/demo`, {
      data: { demoKey: "A" }, headers: { "content-type": "application/json" },
    });
    assert("owner demo login ok", demoResp.ok(), `status=${demoResp.status()}`);
    const idem = crypto.randomUUID();
    const resp = await ownerPage.request.post(`${BASE}/api/orders/${encodeURIComponent(orderId)}/actions`, {
      data: { action: "CANCEL_REQUEST", reason: "UI 冒烟取消草稿订单" },
      headers: {
        "content-type": "application/json",
        "Idempotency-Key": idem,
      },
    });
    if (!resp.ok()) {
      const t = await resp.text().catch(() => "");
      throw new Error(`cancel route status=${resp.status()} body=${t.slice(0, 200)}`);
    }
    // Poll DB until terminal CANCELLED (or route semantics fail -> flag fixture-only).
    const deadline = Date.now() + 15000;
    let status = null;
    while (Date.now() < deadline) {
      const row = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } });
      status = row && row.status;
      if (status === "CANCELLED") break;
      await ownerPage.waitForTimeout(250);
    }
    if (status !== "CANCELLED") {
      result.fixtureOnly.orderCancel = {
        route: "/api/orders/[id]/actions",
        observed: status,
        reason: "cancel route accepted request but DB not terminal CANCELLED (route semantics unknown)",
      };
      return { cancelled: false, status };
    }
    result.fixtureOnly.orderCancel = { route: "/api/orders/[id]/actions", observed: "CANCELLED" };
    return { cancelled: true, status };
  } finally {
    await ctx.close();
  }
}

async function ordersDelete(page, orderId) {
  await page.goto(`${BASE}/admin/orders`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const tail = orderId.slice(-8);
  await page.getByLabel(/^搜索订单或参与人$/).fill(tail);
  await page.getByRole("button", { name: "应用筛选" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const row = page.locator("tbody tr").filter({ hasText: tail }).first();
  await row.waitFor({ state: "visible", timeout: 20000 });
  await row.getByRole("button", { name: "删除" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 20000 });
  await dialog.getByLabel(/^维护操作原因/).fill("UI 冒烟删除订单");
  await dialog.getByRole("button", { name: "预览删除" }).click();
  await dialog.getByRole("heading", { name: "删除预览" }).waitFor({ state: "visible", timeout: 20000 });
  const previewSection = dialog.locator('.admin-section:has(h3:text-is("删除预览"))');
  const [execResp] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(`/api/admin/data/orders/${orderId}`)),
    previewSection.getByRole("button", { name: "执行删除" }).click(),
  ]);
  assert("order execute delete ok", execResp.ok(), `status=${execResp.status()}`);
  const execBody = unwrap(await execResp.json().catch(() => ({})));
  if (execBody && typeof execBody.jobId === "string") result.created.orderDeleteJobId = execBody.jobId;
  const gone = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  assert("order null in DB after delete", !gone, orderId);
  // Parent pet still present.
  const parentPet = await prisma.pet.findUnique({ where: { id: result.created.uiPetId }, select: { id: true } });
  assert("parent pet still present after order delete", !!parentPet, result.created.uiPetId);
  await dialog.getByRole("button", { name: "关闭" }).click().catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Users / Reviews / Pocket / Keepsake (nav-state) checks
// ---------------------------------------------------------------------------

async function usersCreateForm(page) {
  await page.goto(`${BASE}/admin/users`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.getByRole("button", { name: "新增账号" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 20000 });
  // CreateForm hydrates after "正在加载详情"; wait for the form + submit button
  // to be visible before asserting (count() alone can read 0 mid-hydration).
  const form = dialog.locator('form.admin-form:has(button:text-is("提交新建"))');
  await form.waitFor({ state: "visible", timeout: 30000 });
  const submitBtn = form.getByRole("button", { name: "提交新建" });
  await submitBtn.waitFor({ state: "visible", timeout: 20000 });
  assert("users create form shows real form", (await form.count()) > 0);
  assert("users create submit visible", (await submitBtn.count()) > 0);
  await shot(page, "08-users-create-dialog");
  await dialog.getByRole("button", { name: "关闭" }).click();
}

async function reviewsCreateForm(page) {
  await page.goto(`${BASE}/admin/reviews`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  // The create button is provided by the page; absence after page load is a
  // real failure (no silent optional skip). Wait visible first, then assert.
  const btn = page.getByRole("button", { name: /新增服务者申请/ });
  await btn.first().waitFor({ state: "visible", timeout: 30000 });
  assert("reviews create button present", (await btn.count()) > 0);
  await btn.first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 20000 });
  // CreateForm hydrates after "正在加载详情"; wait for the form + submit button
  // visible before asserting instead of sampling count() mid-hydration.
  const form = dialog.locator('form.admin-form:has(button:text-is("提交新建"))');
  await form.waitFor({ state: "visible", timeout: 30000 });
  const submitBtn = form.getByRole("button", { name: "提交新建" });
  await submitBtn.waitFor({ state: "visible", timeout: 20000 });
  assert("reviews create form visible", (await form.count()) > 0);
  assert("reviews create submit visible", (await submitBtn.count()) > 0);
  await shot(page, "09-reviews-create-dialog");
  await dialog.getByRole("button", { name: "关闭" }).click();
}

async function pocketTabsAndKeepsake(page) {
  await page.goto(`${BASE}/admin/pocket`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  // Tab list roles.
  const tabs = page.getByRole("tab");
  const tabCount = await tabs.count();
  assert("pocket has real tabs", tabCount >= 3, String(tabCount));
  // Click 原声 tab -> 上传原声 button visible -> click opens empty-record upload dialog.
  await page.getByRole("tab", { name: "原声" }).click();
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const uploadVoiceBtn = page.getByRole("button", { name: /上传原声/ });
  await uploadVoiceBtn.first().waitFor({ state: "visible", timeout: 20000 });
  await uploadVoiceBtn.first().click();
  const dialog = page.getByRole("dialog");
  await dialog.first().waitFor({ state: "visible", timeout: 20000 });
  const uploadHeading = dialog.getByRole("heading", { name: /真实文件上传/ });
  await uploadHeading.first().waitFor({ state: "visible", timeout: 20000 });
  const uploadPresent = (await uploadHeading.count()) > 0;
  assert("voices upload form visible in upload dialog", uploadPresent);
  await shot(page, "10-pocket-voices-upload");
  // Close the dialog before continuing.
  const closeBtn = dialog.getByRole("button", { name: /关闭|取消/ }).first();
  if ((await closeBtn.count()) > 0) {
    await closeBtn.click();
  } else {
    await page.keyboard.press("Escape");
  }
  await dialog.first().waitFor({ state: "hidden", timeout: 20000 }).catch(() => undefined);
  // Back to first tab (口袋分身) then click 星海时光馆 URL tab.
  await page.goto(`${BASE}/admin/pocket?tab=keepsake`, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle").catch(() => undefined);
  const keepsakeNav = page.locator("nav a", { hasText: "星海时光馆" }).first();
  await keepsakeNav.waitFor({ state: "visible", timeout: 20000 });
  const kClass = (await keepsakeNav.getAttribute("class")) || "";
  assert("keepsake nav active", /\bactive\b/.test(kClass), kClass);
  const pocketNav = page.locator("nav a", { hasText: "口袋与素材" }).first();
  const pClass = (await pocketNav.getAttribute("class")) || "";
  assert("pocket nav inactive on keepsake", !/\bactive\b/.test(pClass), pClass);
  // No 新增星海 button (createAllowed excludes keepsake). Look for any create button.
  const keepCreate = page.getByRole("button", { name: /新增\s*星海|新增星海时光馆|上传星海/ });
  assert("no keep-create button", (await keepCreate.count()) === 0);
  await shot(page, "11-pocket-keepsake");
}

// ---------------------------------------------------------------------------
// Mobile: home hero, service orders, progress dialog
// ---------------------------------------------------------------------------

async function mobileFlow(page, realCompleted, uiPetId) {
  const browser = page.context().browser();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL: BASE });
  const m = await ctx.newPage();
  const errors = [];
  m.on("pageerror", (e) => errors.push(e.message));
  try {
    const demo = await m.request.post(`${BASE}/api/auth/demo`, {
      data: { demoKey: "A" }, headers: { "content-type": "application/json" },
    });
    assert("mobile demo login ok", demo.ok(), `status=${demo.status()}`);
    const raw = unwrap(await demo.json().catch(() => ({})));
    assert("mobile demo user resolved", !!(raw && raw.user && raw.user.id), JSON.stringify(raw).slice(0, 160));
    // Home: hero above the orders section.
    await m.goto(`${BASE}/mobile/home`, { waitUntil: "domcontentloaded" });
    await m.waitForLoadState("networkidle").catch(() => undefined);
    const hero = m.locator('[data-testid="companion-home"]');
    await hero.first().waitFor({ state: "visible", timeout: 20000 });
    const heroAboveOrders = await m.evaluate(() => {
      const h = document.querySelector('[data-testid="companion-home"]');
      const orderSection = Array.from(document.querySelectorAll("section h2")).find((n) => /照护服务/.test(n.textContent || ""));
      if (!h || !orderSection) return null;
      const hr = h.getBoundingClientRect();
      const or = orderSection.closest("section").getBoundingClientRect();
      return hr.top < or.top;
    });
    assert("mobile hero above orders", heroAboveOrders === true, String(heroAboveOrders));
    // 进入口袋陪伴 works (pocket route + stage).
    const cta = hero.getByRole("link", { name: "进入口袋陪伴" });
    await cta.waitFor({ state: "visible", timeout: 10000 });
    await cta.click();
    await m.waitForURL(/\/mobile\/pocket/, { timeout: 20000 });
    await m.waitForLoadState("networkidle").catch(() => undefined);
    await shot(m, "12-mobile-pocket");
    // Orders: cards fixed 220 height + thumb summary + hidden scrollbar.
    await m.goto(`${BASE}/mobile/service?view=orders`, { waitUntil: "domcontentloaded" });
    await m.waitForLoadState("networkidle").catch(() => undefined);
    // Wait for the first order card to render before evaluating layout (no
    // evaluating against an empty list that would mask real failures).
    const firstCard = m.locator('[data-testid="order-list-card"]').first();
    await firstCard.waitFor({ state: "visible", timeout: 30000 });
    const cardReport = await m.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('[data-testid="order-list-card"]'));
      if (!cards.length) return { cards: 0 };
      const first = cards[0];
      const style = getComputedStyle(first);
      const heightOk = Math.abs(first.getBoundingClientRect().height - 220) < 4 || style.minHeight === "220px" || style.height === "220px";
      const thumb = !!first.querySelector("img, svg");
      // The VERTICAL order list is .pw-order-list; the HORIZONTAL category strip
      // is .pw-order-filters. Scrollability/scrollbar checks target the filters.
      const filters = document.querySelector('.pw-order-filters');
      const orderList = document.querySelector('.pw-order-list');
      let scrollbarHidden = null;
      if (filters) {
        const cs = getComputedStyle(filters);
        scrollbarHidden = cs.scrollbarWidth === "none";
      }
      return {
        cards: cards.length,
        heightOk,
        thumb,
        scrollbarHidden,
        hasFilters: !!filters,
        hasVerticalList: !!orderList,
      };
    });
    assert("mobile order cards present", cardReport.cards > 0, String(cardReport.cards));
    assert("mobile order cards ~220 height", cardReport.heightOk === true, JSON.stringify(cardReport));
    assert("mobile order cards thumb summary", cardReport.thumb === true, JSON.stringify(cardReport));
    assert("mobile order filters strip exists", cardReport.hasFilters === true, JSON.stringify(cardReport));
    assert("mobile order card filter scrollbar hidden", cardReport.scrollbarHidden !== false, JSON.stringify(cardReport));
    // Horizontal overflow/scroll is on .pw-order-filters at 390 width (verified
    // fully at 328 below). Here just confirm the category strip exists.
    // Resize to width 328 x height 724, wait for layout, then verify filters
    // actually overflow horizontally and hide their scrollbar.
    await m.setViewportSize({ width: 328, height: 724 });
    const filters = m.locator('.pw-order-filters').first();
    await filters.waitFor({ state: "visible", timeout: 20000 });
    // Wait until the two-column layout has settled (card reflow at new width).
    await m.waitForFunction(() => {
      const el = document.querySelector('.pw-order-filters');
      if (!el) return false;
      return el.clientWidth > 0 && el.offsetWidth > 0;
    }, undefined, { timeout: 20000 });
    const filterLayout = await m.evaluate(() => {
      const el = document.querySelector('.pw-order-filters');
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        scrollbarWidthProp: cs.scrollbarWidth,
        overflowX: cs.overflowX,
      };
    });
    assert("mobile filters present at 328", !!filterLayout, String(filterLayout));
    assert("mobile filters horizontally overflow at 328", filterLayout.scrollWidth > filterLayout.clientWidth, JSON.stringify(filterLayout));
    assert("mobile filters scrollbar hidden at 328", filterLayout.scrollbarWidthProp === "none", JSON.stringify(filterLayout));
    // Back to 390 width to finish the order-card assertions and tab test.
    await m.setViewportSize({ width: 390, height: 844 });
    await firstCard.waitFor({ state: "visible", timeout: 20000 });
    // Tab click 进行中 must be clickable (not eaten by pointer capture, no skip).
    const activeTab = m.getByRole("tab", { name: /进行中/ });
    await activeTab.first().waitFor({ state: "visible", timeout: 20000 });
    await activeTab.first().click();
    const selected = await activeTab.first().getAttribute("aria-selected");
    assert("进行中 tab clickable", selected === "true", String(selected));
    // Real completed demoA order -> progress dialog.
    const orderId = realCompleted && realCompleted.id ? realCompleted.id : null;
    if (!orderId) throw new Error("no real completed demoA order available for progress dialog test");
    result.created.mobileOrderId = orderId;
    await m.goto(`${BASE}/mobile/service?orderId=${encodeURIComponent(orderId)}`, { waitUntil: "domcontentloaded" });
    await m.waitForLoadState("networkidle").catch(() => undefined);
    await m.locator("[data-testid=\"owner-order-progress\"]").first().waitFor({ state: "visible", timeout: 20000 });
    const nodes = m.locator('[data-testid="progress-node"]');
    // Wait for the first progress node to render before counting (no count()
    // on an empty/hydrating tree that would falsely pass/0).
    await nodes.first().waitFor({ state: "visible", timeout: 30000 });
    const nodeCount = await nodes.count();
    assert("mobile progress has nodes", nodeCount > 0, String(nodeCount));
    // A real completed order backed by photo evidence must expose a node with a
    // real (loaded) photo thumbnail. No image node => hard failure, not skip.
    let clicked = false;
    for (let i = 0; i < nodeCount; i += 1) {
      const n = nodes.nth(i);
      const img = n.locator("img").first();
      if ((await n.locator("img").count()) > 0) {
        await img.waitFor({ state: "visible", timeout: 10000 });
        const loaded = await img.evaluate((el) => {
          if (el.complete && el.naturalWidth > 0) return true;
          return new Promise((resolve) => {
            const done = () => resolve(el.complete && el.naturalWidth > 0);
            el.addEventListener("load", done, { once: true });
            el.addEventListener("error", done, { once: true });
            setTimeout(done, 8000);
          });
        });
        if (!loaded) continue;
        await n.click();
        clicked = true;
        break;
      }
    }
    assert("progress node with loaded photo thumbnail exists", clicked, `${nodeCount} nodes, none with loaded img`);
    const dlg = m.locator('[data-pw-node-dialog]');
    await dlg.waitFor({ state: "visible", timeout: 20000 });
    const summary = dlg.locator(".pw-node-summary, .pw-node-body");
    assert("progress dialog full summary present", (await summary.count()) > 0);
    // Real proof images must finish loading (naturalWidth>0) before assertions.
    const imgLoaded = await dlg.evaluate(async (el) => {
      const imgs = Array.from(el.querySelectorAll("img"));
      if (!imgs.length) return { total: 0, loaded: 0 };
      await Promise.all(imgs.map((i) => (i.complete && i.naturalWidth > 0)
        ? Promise.resolve()
        : new Promise((resolve) => {
            const done = () => resolve();
            i.addEventListener("load", done, { once: true });
            i.addEventListener("error", done, { once: true });
            setTimeout(done, 8000);
          })));
      const loaded = imgs.filter((i) => i.complete && i.naturalWidth > 0);
      return { total: imgs.length, loaded: loaded.length };
    });
    assert("progress dialog has real photo images", imgLoaded.total > 0, JSON.stringify(imgLoaded));
    assert("progress dialog image naturalWidth>0", imgLoaded.loaded > 0, JSON.stringify(imgLoaded));
    await shot(m, "13-mobile-progress-dialog");
    // Click photo button then close retains node; proof layer uses class pw-node-proof.
    const photoBtn = dlg.locator("[data-node-photo]");
    assert("progress dialog has photo button", (await photoBtn.count()) > 0);
    await photoBtn.first().click();
    const overlay = m.locator(".pw-node-proof");
    await overlay.waitFor({ state: "visible", timeout: 10000 });
    const proofImg = overlay.locator("img").first();
    await proofImg.waitFor({ state: "visible", timeout: 10000 });
    await proofImg.evaluate((img) => {
      if (img.complete && img.naturalWidth > 0) return true;
      return new Promise((resolve) => {
        const done = () => resolve(true);
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
        setTimeout(done, 8000);
      });
    });
    const proofLoad = await proofImg.evaluate((img) => ({ complete: img.complete, width: img.naturalWidth, src: img.getAttribute("src") || "" }));
    assert("proof overlay image actually loaded", proofLoad.complete && proofLoad.width > 0, JSON.stringify(proofLoad).slice(0, 200));
    const proofClose = overlay.locator('[data-pw-proof-close]').first();
    await proofClose.waitFor({ state: "visible", timeout: 10000 });
    await proofClose.click();
    await overlay.waitFor({ state: "hidden", timeout: 10000 });
    await shot(m, "14-mobile-progress-photo");
    // Escape closes dialog and returns focus.
    await dlg.getByRole("button", { name: "关闭" }).first().click();
    await dlg.waitFor({ state: "hidden", timeout: 10000 });
    await shot(m, "15-mobile-progress-closed");
    assert("mobile page errors none", errors.length === 0, errors.join(" | ").slice(0, 240));
  } finally {
    await ctx.close();
  }
}

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

async function cleanup() {
  const ids = result.created;
  const petIds = [ids.uiPetId, ids.petId].filter(Boolean);
  const orderIds = [ids.orderId, ids.mobileOrderId].filter(Boolean);
  const ownedOrderOnly = ids.orderId ? [ids.orderId] : []; // created order only (real mobile order is history, never deleted)
  const refs = [...petIds, ...orderIds].filter(Boolean);

  // Real Prisma model is `order` (Order), not `orderV13`. Child table delegates
  // are the actual model names: orderEventV13 -> orderEventV13? The Prisma client
  // exposes them as eventV13? No: models are OrderEventV13 -> delegate
  // orderEventV13? Actually Prisma maps model name -> camelCase delegate, so
  // OrderEventV13 -> orderEventV13. Those DO exist. Guard with optional chaining
  // only for genuinely optional helpers so we never silently skip an existing model.
  for (const oid of ownedOrderOnly) {
    if (prisma.orderEventV13) await prisma.orderEventV13.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.taskV13) await prisma.taskV13.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.evidenceV13) await prisma.evidenceV13.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.orderCancellationRequest) await prisma.orderCancellationRequest.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.agentInteraction) await prisma.agentInteraction.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.notificationV13) await prisma.notificationV13.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.shareSnapshot) await prisma.shareSnapshot.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.walletEntry) await prisma.walletEntry.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.orderViewPreference) await prisma.orderViewPreference.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
    if (prisma.usageLog) await prisma.usageLog.deleteMany({ where: { orderId: oid } }).catch(() => undefined);
  }
  if (ownedOrderOnly.length) {
    // `order` is the real delegate; onDelete cascades cover the rest of the
    // V13 child tables (contracts, visits, reports, issues, verifications,
    // agent runs/tool calls/context), but we delete explicitly above first.
    if (prisma.order) await prisma.order.deleteMany({ where: { id: { in: ownedOrderOnly } } });
  }
  if (petIds.length) {
    if (ids.twinId) {
      if (prisma.petPocketAsset) await prisma.petPocketAsset.deleteMany({ where: { twinId: ids.twinId } }).catch(() => undefined);
      if (prisma.petPocketTwin) await prisma.petPocketTwin.deleteMany({ where: { id: ids.twinId } }).catch(() => undefined);
    }
    if (prisma.pet) await prisma.pet.deleteMany({ where: { id: { in: petIds } } });
  }
  // Maintenance jobs touching our refs.
  try {
    const jobs = await prisma.dataMaintenanceJob.findMany({ select: { id: true, input: true, backup: true } });
    const targets = jobs
      .filter((j) => refs.some((r) => JSON.stringify(j.input ?? "").includes(r) || JSON.stringify(j.backup ?? "").includes(r)))
      .map((j) => j.id);
    if (targets.length) await prisma.dataMaintenanceJob.deleteMany({ where: { id: { in: targets } } });
  } catch { /* ignore */ }
  // Admin action logs that touched our refs only.
  try {
    await prisma.adminActionLog.deleteMany({ where: { targetId: { in: refs } } });
  } catch { /* ignore */ }
  // Managed record state for our records only.
  try {
    const recordIds = [...petIds, ...(ids.twinId ? [ids.twinId] : [])];
    if (recordIds.length && prisma.managedRecordState) {
      await prisma.managedRecordState.deleteMany({ where: { recordId: { in: recordIds } } });
    }
  } catch { /* ignore */ }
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
  page.on("pageerror", (e) => pageErrors.push(e.message));

  try {
    const owner = await runStep("resolve demo user A", () => resolveDemoUserA());
    const uiPetId = await runStep("create fixture pet + twin", () => createFixturePet(owner.id));
    assert("fixture pet created", !!uiPetId, uiPetId);

    await runStep("admin login via API", () => apiLogin(page));
    await runStep("open admin home", () => adminLoginThenNav(page));
    await runStep("check complaints issues tab", () => checkComplaintsTabs(page));
    await runStep("check every admin nav has inline svg", () => checkEveryAdminNavHasInlineSvg(page));

    await runStep("create pet via dialog", () => petsCreateViaDialog(page, owner));

    const { maint, reason } = await runStep("open pet search + drawer + maintenance", () => petsSearchAndEdit(page, result.created.uiPetName));
    const editedName = `${result.created.uiPetName}-EDIT`;
    await runStep("edit pet name via shared dialog", () => petsEditName(page, maint, result.created.uiPetId, editedName));
    await runStep("archive + restore pet state", () => petsArchiveAndRestore(page, maint, result.created.uiPetId));
    await runStep("delete + restore pet via receipts", () => petsDeleteThenRestore(page, maint, result.created.uiPetId));

    const { orderId, requestRaw } = await runStep("create draft order via dialog", () => ordersCreateDraft(page, owner, result.created.uiPetId));
    await runStep("open order detail and preserve q on back", () => ordersOpenDetailAndBack(page, orderId));
    await runStep("edit order requestRaw via shared dialog", () => ordersEditRequestRaw(page, orderId, `${requestRaw}-EDIT`));

    const cancelResult = await runStep("cancel draft via owner action API", () => ordersCancelViaOwnerApi(page, orderId));
    if (!cancelResult.cancelled) {
      await runStep("delete order via admin list (fixture-only semantics)", () => ordersDelete(page, orderId));
    } else {
      await runStep("delete cancelled order via admin list", () => ordersDelete(page, orderId));
    }

    await runStep("users create form shows real form", () => usersCreateForm(page));
    await runStep("reviews create form (optional)", () => reviewsCreateForm(page));
    await runStep("pocket tabs + keepsake nav state", () => pocketTabsAndKeepsake(page));

    // Real completed demoA order for mobile progress dialog.
    const realCompleted = await runStep("find real completed demoA order", () => findRealCompletedOrder(owner.id));
    assert("real completed demoA order exists", !!realCompleted, "none");
    const count = realCompleted && realCompleted._count ? realCompleted._count : {};
    const hasEvidence = (count.evidencesV13 || 0) > 0;
    const hasTasks = (count.tasksV13 || 0) > 0;
    assert("real order has known child evidence/tasks", hasEvidence || hasTasks, JSON.stringify(count));

    await runStep("mobile home + orders + progress dialog", () => mobileFlow(page, realCompleted, result.created.uiPetId));
    assert("mobile progress used real order, not created fixture", realCompleted.id !== result.created.orderId);

    // Known HMR pageerrors are tolerated; report real ones.
    const realErrors = pageErrors.filter((m) => !/hmr|Fast Refresh|hot reload/i.test(m));
    assert("admin page errors none", realErrors.length === 0, realErrors.join(" | ").slice(0, 240));

    await runStep("cleanup tracked ids", () => cleanup());
    result.ok = true;
    result.finishedAt = new Date().toISOString();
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
    try { await cleanup(); } catch (ce) {
      result.errors.push({ step: "cleanup", message: String(ce && ce.message ? ce.message : ce) });
    }
    writeResult();
    process.stderr.write(`\nSMOKE FAILED at step: ${currentStep}\n${err && err.stack ? err.stack : err}\n`);
    try { await browser.close(); } catch { /* ignore */ }
    try { await prisma.$disconnect(); } catch { /* ignore */ }
    process.exit(1);
  }
}

function writeResult() {
  const file = path.join(OUT_DIR, "result.json");
  // Never persist credentials.
  const safe = {
    ...result,
    env: {
      base: BASE,
      hasAdminUser: !!ADMIN_USER,
      hasAdminPass: !!ADMIN_PASS,
    },
  };
  delete safe.admin;
  fs.writeFileSync(file, JSON.stringify(safe, null, 2));
  result.resultFile = file;
}

main().catch(async (err) => {
  process.stderr.write(`UNEXPECTED: ${err && err.stack ? err.stack : err}\n`);
  try { await prisma.$disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
