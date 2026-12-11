#!/usr/bin/env node
/**
 * Real-UI smoke for local admin managed actions (SUPER console).
 *
 *   node --env-file=.env.local scripts/local-admin-actions-smoke.cjs
 *
 * Env:
 *   BASE_URL / BASE                 (default http://localhost:3192)
 *   SMOKE_OUTPUT_DIR                (default ./smoke-output)
 *   PREVIEW_ADMIN_USERNAME / PREVIEW_ADMIN_PASSWORD   (never logged)
 *
 * Everything is fixture-scoped: one isolated zero-balance user, one pending
 * ProviderApplication, one admin-adjustment WalletEntry on that user. Cleanup
 * only touches rows we created; pre-existing data is never deleted.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");
const { chromium } = require("@playwright/test");
const { PrismaClient } = require("@prisma/client");
const sharp = require("sharp");

const BASE = (process.env.BASE_URL || process.env.BASE || "http://localhost:3192").replace(/\/$/, "");
const OUT = path.resolve(process.cwd(), process.env.SMOKE_OUTPUT_DIR || "smoke-output");
const ADMIN_USER = process.env.PREVIEW_ADMIN_USERNAME || "";
const ADMIN_PASS = process.env.PREVIEW_ADMIN_PASSWORD || "";

const prisma = new PrismaClient();
const TAG = `smoke-${Date.now()}-${randomUUID().slice(0, 8)}`;

const LIST_KEYS = [
  "users", "providers", "provider-applications", "provider-documents", "pets", "addresses",
  "conversations", "orders", "contracts", "visits", "tasks", "evidences", "verifications",
  "reports", "complaints", "wallet-entries", "payment-orders", "postcards", "moments",
  "voices", "pocket-assets", "pocket-twins", "knowledge-cards", "admin-audit", "media",
];

const results = { startedAt: new Date().toISOString(), baseUrl: BASE, tag: TAG, steps: [], fixtures: {}, cleanup: null, ok: false, error: null };

function record(step, ok, detail) {
  results.steps.push({ step, ok, detail: detail || null, at: new Date().toISOString() });
}

function unwrap(json) {
  if (json && typeof json === "object" && "data" in json) return json.data;
  return json;
}

async function screenshot(page, name) {
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true }).catch(() => undefined);
}

async function makePng() {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, `doc-${TAG}.png`);
  await sharp({ create: { width: 24, height: 24, channels: 3, background: { r: 30, g: 144, b: 255 } } })
    .png()
    .toFile(file);
  return file;
}

async function apiLogin(context) {
  if (!ADMIN_USER || !ADMIN_PASS) throw new Error("PREVIEW_ADMIN_USERNAME / PREVIEW_ADMIN_PASSWORD missing");
  const res = await context.request.post(`${BASE}/api/admin/auth/login`, {
    data: { username: ADMIN_USER, password: ADMIN_PASS },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok()) throw new Error(`admin login failed: HTTP ${res.status()}`);
  return unwrap(body);
}

async function seedFixtures(pngPath) {
  const user = await prisma.user.create({
    data: { displayName: `SMOKE ${TAG}`, role: "USER", walletCents: 0 },
    select: { id: true },
  });
  results.fixtures.userId = user.id;

  const app = await prisma.providerApplication.create({
    data: {
      applicantId: user.id,
      status: "pending",
      version: 1,
      bio: `SMOKE bio ${TAG}`,
      priceText: "面议",
      serviceTypes: ["pet_sitting"],
      species: ["dog", "cat"],
      districts: ["chaoyang"],
      originLatitude: 39.9042,
      originLongitude: 116.4074,
      serviceRadiusM: 5000,
    },
    select: { id: true },
  });
  results.fixtures.applicationId = app.id;

  const idem = `smoke-admin-entry:${TAG}`;
  const entry = await prisma.walletEntry.create({
    data: {
      userId: user.id,
      kind: "ADMIN_ADJUSTMENT",
      amountCents: 0,
      balanceAfterCents: 0,
      idempotencyKey: idem,
    },
    select: { id: true },
  });
  results.fixtures.walletEntryId = entry.id;
  results.fixtures.pngPath = pngPath;
}

async function listApiChecks(adminContext) {
  for (const key of LIST_KEYS) {
    const res = await adminContext.request.get(`${BASE}/api/admin/data/${encodeURIComponent(key)}?page=1`);
    record(`GET /api/admin/data/${key}`, res.ok(), { status: res.status() });
  }
  const cat = await adminContext.request.get(`${BASE}/api/admin/data`);
  record("GET /api/admin/data catalog", cat.ok(), { status: cat.status() });
  const catBody = cat.ok() ? unwrap(await cat.json().catch(() => null)) : null;
  const keys = Array.isArray(catBody?.resources) ? catBody.resources.map((r) => r.key) : [];
  record("catalog contains list keys", LIST_KEYS.every((k) => keys.includes(k)), { missing: LIST_KEYS.filter((k) => !keys.includes(k)) });
}

async function anonymousChecks(browser) {
  const ctx = await browser.newContext();
  try {
    for (const key of ["users", "wallet-entries", "provider-applications"]) {
      const res = await ctx.request.get(`${BASE}/api/admin/data/${encodeURIComponent(key)}?page=1`);
      record(`anonymous GET /api/admin/data/${key} -> 401`, res.status() === 401, { status: res.status() });
    }
  } finally {
    await ctx.close();
  }
}

async function uiProviderDocumentUpload(page, pngPath) {
  const applicationId = results.fixtures.applicationId;
  const url = `${BASE}/admin/data?resource=provider-documents`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: "真实文件上传" }).waitFor({ timeout: 30000 });

  const targetInput = page.locator('label.admin-field', { hasText: "目标 申请 ID" }).locator("input").first();
  await targetInput.fill(applicationId);

  await page.locator('input[type="file"]').setInputFiles(pngPath);
  const reasonInput = page.locator('label.admin-field', { hasText: "上传说明" }).locator("input").first();
  await reasonInput.fill(`SMOKE 资质补充 ${TAG}`);

  const respPromise = page.waitForResponse(
    (r) => /\/api\/admin\/data\/provider-documents\/[^/?]+\/upload$/.test(r.url().split("?")[0]) && r.request().method() === "POST",
    { timeout: 60000 },
  );
  await page.getByRole("button", { name: "上传文件" }).click();
  const resp = await respPromise;
  const body = await resp.json().catch(() => null);
  const docId = resp.ok() ? unwrap(body)?.id : null;
  record("UI provider-documents upload", resp.ok() && !!docId, { status: resp.status(), docId: docId || null });
  if (!docId) throw new Error("provider-documents upload did not return a doc id");

  const doc = await prisma.providerDocument.findUnique({ where: { id: docId }, select: { id: true, type: true, applicationId: true } });
  const ok = !!doc && doc.type === "HEALTH_REPORT" && doc.applicationId === applicationId;
  record("provider-document persisted with default type HEALTH_REPORT", ok, doc ? { type: doc.type } : null);
  if (!ok) throw new Error("provider-document type mismatch");
  results.fixtures.documentId = docId;
}

async function uiProviderApplicationAction(page) {
  const applicationId = results.fixtures.applicationId;
  const targetUrl = `${BASE}/admin/data?resource=provider-applications&recordId=${encodeURIComponent(applicationId)}`;
  await page.goto(targetUrl, { waitUntil: "domcontentloaded" });

  const expandBtn = page.getByRole("button", { name: /展开[：:].*退回补充材料/ });
  await expandBtn.waitFor({ timeout: 30000 });
  await expandBtn.click();

  const reasonLabel = page.getByLabel("操作原因（必填，至少 3 字）", { exact: true });
  await reasonLabel.fill(`SMOKE 退回补充材料 ${TAG}`);

  const respPromise = page.waitForResponse(
    (r) => r.url().includes(`/api/admin/data/provider-applications/${applicationId}/domain-action`) && r.request().method() === "POST",
    { timeout: 60000 },
  );
  await page.getByRole("button", { name: "执行操作" }).click();
  const resp = await respPromise;
  const body = resp.ok() ? unwrap(await resp.json().catch(() => null)) : null;
  record("UI provider-application REQUEST_MORE", resp.ok(), { status: resp.status(), body: body || null });
  if (!resp.ok()) throw new Error(`provider-application action failed HTTP ${resp.status()}`);

  const app = await prisma.providerApplication.findUnique({ where: { id: applicationId }, select: { status: true, version: true } });
  record("provider-application status needs_more_info", app?.status === "needs_more_info", app ? { status: app.status, version: app.version } : null);
  if (app?.status !== "needs_more_info") throw new Error(`application status is ${app?.status}`);
}

async function uiWalletAdjust(page) {
  const entryId = results.fixtures.walletEntryId;
  const userId = results.fixtures.userId;
  const targetUrl = `${BASE}/admin/data?resource=wallet-entries&recordId=${encodeURIComponent(entryId)}`;
  await page.goto(targetUrl, { waitUntil: "domcontentloaded" });

  const expandBtn = page.getByRole("button", { name: /展开[：:].*模拟调账/ });
  await expandBtn.waitFor({ timeout: 30000 });
  await expandBtn.click();

  await page.getByLabel("调账金额（整数分，正=加分，负=扣分，不能为 0）", { exact: true }).fill("100");
  await page.getByLabel("操作原因（必填，至少 3 字）", { exact: true }).fill(`SMOKE 模拟调账 ${TAG}`);

  const respPromise = page.waitForResponse(
    (r) => r.url().includes(`/api/admin/data/wallet-entries/${entryId}/domain-action`) && r.request().method() === "POST",
    { timeout: 60000 },
  );
  await page.getByRole("button", { name: "执行操作" }).click();
  const resp = await respPromise;
  const body = resp.ok() ? unwrap(await resp.json().catch(() => null)) : null;
  record("UI wallet-entries ADJUST", resp.ok(), { status: resp.status(), body: body || null });
  if (!resp.ok()) throw new Error(`wallet adjust failed HTTP ${resp.status()}`);

  // Balance + new ADMIN_ADJUSTMENT entry, original entry untouched.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { walletCents: true } });
  record("user balance is 100", user?.walletCents === 100, { walletCents: user?.walletCents ?? null });
  const created = await prisma.walletEntry.findFirst({
    where: { userId, kind: "ADMIN_ADJUSTMENT", amountCents: 100 },
    select: { id: true, balanceAfterCents: true },
  });
  record("new ADMIN_ADJUSTMENT entry created", !!created && created.balanceAfterCents === 100, created || null);
  const original = await prisma.walletEntry.findUnique({ where: { id: entryId }, select: { amountCents: true, balanceAfterCents: true } });
  record("original wallet entry unchanged", original?.amountCents === 0 && original?.balanceAfterCents === 0, original || null);
  if (user?.walletCents !== 100 || !created) throw new Error("wallet adjust post-conditions failed");

  // Deep-link should have switched to the users resource for this user.
  await page.waitForURL((u) => u.searchParams.get("resource") === "users" && u.searchParams.get("recordId") === userId, { timeout: 30000 });
  const detailResp = await page.waitForResponse(
    (r) => r.url().includes(`/api/admin/data/users/${userId}`) && r.request().method() === "GET",
    { timeout: 30000 },
  ).catch(() => null);
  const status = detailResp ? detailResp.status() : 0;
  record("URL switched to users record, no 404", status === 200, { status });
}

async function cleanup() {
  const out = { deleted: {}, errors: [] };
  const run = async (label, fn) => {
    try {
      const n = await fn();
      out.deleted[label] = n;
    } catch (e) {
      out.errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const f = results.fixtures;
  // Cleanup only touches fixture-scoped ids and our own doc/review-log/app/user/audit rows.
  const fixtureTargetIds = [f.applicationId, f.walletEntryId, f.userId].filter(Boolean);

  if (f.userId) {
    await run("adminActionLogs", () => fixtureTargetIds.length
      ? prisma.adminActionLog.deleteMany({ where: { targetId: { in: fixtureTargetIds } } }).then((r) => r.count)
      : 0);
    await run("dataMaintenanceJobs", () => prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: { not: "" }, input: { path: ["userId"], equals: f.userId } } }).then((r) => r.count));
    if (f.reviewLogIds && f.reviewLogIds.length) {
      await run("providerReviewLogs", () => prisma.providerReviewLog.deleteMany({ where: { id: { in: f.reviewLogIds } } }).then((r) => r.count));
    }
    await run("walletEntries", () => prisma.walletEntry.deleteMany({ where: { userId: f.userId } }).then((r) => r.count));
    if (f.documentId) await run("providerDocuments", () => prisma.providerDocument.delete({ where: { id: f.documentId } }).then(() => 1));
    if (f.applicationId) await run("providerApplications", () => prisma.providerApplication.delete({ where: { id: f.applicationId } }).then(() => 1));
    await run("user", () => prisma.user.delete({ where: { id: f.userId } }).then(() => 1));
  }

  if (f.pngPath && fs.existsSync(f.pngPath)) await run("pngFile", async () => { fs.unlinkSync(f.pngPath); return 1; });
  return out;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const pngPath = await makePng();

  const browser = await chromium.launch({ headless: true });
  let page;
  try {
    const adminContext = await browser.newContext();
    await apiLogin(adminContext);

    await seedFixtures(pngPath);
    record("fixtures seeded", true, { userId: results.fixtures.userId, applicationId: results.fixtures.applicationId, walletEntryId: results.fixtures.walletEntryId });

    await listApiChecks(adminContext);
    await anonymousChecks(browser);

    page = await adminContext.newPage();
    await uiProviderDocumentUpload(page, pngPath);
    await screenshot(page, "01-provider-document-upload");

    await uiProviderApplicationAction(page);
    await screenshot(page, "02-provider-application-needs-info");

    await uiWalletAdjust(page);
    await screenshot(page, "03-wallet-adjust-and-users-deeplink");

    results.ok = results.steps.every((s) => s.ok);
  } catch (err) {
    results.error = err instanceof Error ? err.message : String(err);
    results.ok = false;
    if (page) {
      try {
        const bodyText = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
        results.failureContext = { bodyExcerpt: bodyText.slice(0, 4000) };
        const shotName = `failure-${Date.now()}`;
        await screenshot(page, shotName);
        results.failureContext.screenshot = `${shotName}.png`;
      } catch (_) { /* best effort */ }
    }
    throw err;
  } finally {
    if (page) await page.close().catch(() => undefined);
    results.cleanup = await cleanup().catch((e) => ({ errors: [String(e)] }));
    await browser.close().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    results.finishedAt = new Date().toISOString();
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(results, null, 2));
    if (!results.ok) {
      fs.writeFileSync(path.join(OUT, "error.json"), JSON.stringify({ ok: false, error: results.error, steps: results.steps }, null, 2));
    }
  }
  if (!results.ok) process.exitCode = 1;
}

main().catch((err) => {
  results.error = err instanceof Error ? err.message : String(err);
  results.ok = false;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify(results, null, 2));
  fs.writeFileSync(path.join(OUT, "error.json"), JSON.stringify({ ok: false, error: results.error, steps: results.steps }, null, 2));
  process.exit(1);
});
