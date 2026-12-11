/* Headless real-stack smoke for pocket companion API + /mobile/pocket/keepsake.
 * Run: node --env-file=.env.local scripts/local-companion-real-smoke.cjs
 * Env: BASE_URL (default http://localhost:3192), OUT_DIR (default ./tmp/companion-smoke)
 * Auth: demoA user via DB lookup by demoKey. Never prints secrets.
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('@playwright/test');
const { PrismaClient } = require('@prisma/client');

const BASE = process.env.BASE_URL || 'http://localhost:3192';
const OUT_DIR = process.env.OUT_DIR || path.join(process.cwd(), 'tmp', 'companion-smoke');
const DEMO_KEY = process.env.DEMO_USER_KEY || 'A';
const prisma = new PrismaClient();

const report = { startedAt: new Date().toISOString(), base: BASE, assertions: [], tracked: { petId: null, twinId: null, idempotencyKeys: [] }, shots: [] };
function ok(name, extra) { report.assertions.push({ name, pass: true, ...(extra || {}) }); }
function addKey(k) { report.tracked.idempotencyKeys.push(k); return k; }

async function loginViaDemo(context) {
  const page = await context.newPage();
  const res = await page.request.post(`${BASE}/api/auth/demo`, { data: { demoKey: DEMO_KEY }, failOnStatusCode: false });
  const body = await res.json().catch(() => ({}));
  assert.ok(res.status() === 200 || res.status() === 201, `demo login status ${res.status()}: ${JSON.stringify(body.error || body).slice(0,200)}`);
  await page.close();
  ok('demo login', { status: res.status() });
}

async function apiFetch(context, method, urlPath, { key, body, accept } = {}) {
  const headers = {};
  if (key) headers['idempotency-key'] = key;
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (accept) headers['accept'] = accept;
  const res = await context.request.fetch(`${BASE}${urlPath}`, { method, headers, data: body !== undefined ? JSON.stringify(body) : undefined, failOnStatusCode: false, timeout: 180000 });
  let json = null;
  const text = await res.text();
  try { json = text ? JSON.parse(text) : null; } catch { json = { _raw: text.slice(0, 500) }; }
  return { status: res.status(), body: json };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const user = await prisma.user.findUnique({ where: { demoKey: DEMO_KEY }, select: { id: true } });
  assert.ok(user, `demo user ${DEMO_KEY} not found in DB`);
  report.ownerId = user.id;

  // Unique smoke pet under ownerA; profile encodes shy personality + no treats truthfully.
  const suffix = crypto.randomUUID();
  const petName = `SMOKE-COMPANION-${suffix.slice(0, 8)}`;
  const pet = await prisma.pet.create({ data: {
    ownerId: user.id, slug: `smoke-companion-${suffix}`, name: petName, species: '猫',
    profile: { color: '玳瑁', personality: '怕生，慢慢熟悉后才会靠近', diet: '家里日常口粮', taboos: '不要零食', careNotes: '这是本地烟测脚本创建的临时档案，仅用于验证陪伴 API' },
    publicPrefs: {},
  } });
  report.tracked.petId = pet.id;
  ok('create smoke pet', { petId: pet.id });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 844 } });
  try {
    await loginViaDemo(context);
    const pocketBase = `/api/pets/${encodeURIComponent(pet.id)}/pocket`;

    // POST init with idempotency key; body:{} required so request.json() succeeds.
    const initKey = addKey(`smoke-init-${suffix}`);
    const init1 = await apiFetch(context, 'POST', `${pocketBase}/init`, { key: initKey, body: {} });
    assert.strictEqual(init1.status, 200, `init status ${init1.status}: ${JSON.stringify(init1.body)}`);
    assert.ok(init1.body.data && init1.body.data.twinId, 'init body.twinId');
    report.tracked.twinId = init1.body.data.twinId;
    const init2 = await apiFetch(context, 'POST', `${pocketBase}/init`, { key: initKey, body: {} });
    assert.strictEqual(init2.status, 200);
    assert.strictEqual(init2.body.data.twinId, init1.body.data.twinId, 'init idempotent twinId');
    ok('init idempotent', { twinId: init1.body.data.twinId });

    // POST chat with real-AI expectations; record modelMode/modelProvider.
    const chatKey = addKey(`smoke-chat-${suffix}`);
    const chat1 = await apiFetch(context, 'POST', `${pocketBase}/chat`, { key: chatKey, body: { message: '今天工作有点累', action: 'chat' } });
    assert.strictEqual(chat1.status, 200, `chat status ${chat1.status}: ${JSON.stringify(chat1.body)}`);
    const msg1 = chat1.body.data || chat1.body;
    assert.ok(typeof msg1.answer === 'string' && msg1.answer.length > 0, 'chat answer non-empty');
    report.chat = { modelMode: msg1.modelMode, modelProvider: msg1.modelProvider };
    if (msg1.modelMode !== 'real') report.notReal = 'chat NOT_REAL (mode != real) — do not call this a real pass';
    else ok('chat real mode recorded', { modelMode: msg1.modelMode, modelProvider: msg1.modelProvider });

    // Same key resend returns same id.
    const chat2 = await apiFetch(context, 'POST', `${pocketBase}/chat`, { key: chatKey, body: { message: '今天工作有点累', action: 'chat' } });
    assert.strictEqual(chat2.status, 200);
    assert.strictEqual((chat2.body.data || chat2.body).id, msg1.id, 'chat idempotent same id');
    ok('chat idempotent', { id: msg1.id });

    // PATCH mode KEEPSAKE confirmed:false must be 409.
    const modeKeyFalse = addKey(`smoke-mode-no-${suffix}`);
    const modeNo = await apiFetch(context, 'PATCH', `${pocketBase}/mode`, { key: modeKeyFalse, body: { mode: 'KEEPSAKE', confirmed: false } });
    assert.strictEqual(modeNo.status, 409, `mode confirmed:false status ${modeNo.status}`);
    assert.strictEqual(modeNo.body.error && modeNo.body.error.code, 'OWNER_CONFIRMATION_REQUIRED');
    ok('mode requires confirmation', { code: 'OWNER_CONFIRMATION_REQUIRED' });

    const modeKeyTrue = addKey(`smoke-mode-yes-${suffix}`);
    const modeYes = await apiFetch(context, 'PATCH', `${pocketBase}/mode`, { key: modeKeyTrue, body: { mode: 'KEEPSAKE', confirmed: true } });
    assert.strictEqual(modeYes.status, 200, `mode confirmed:true status ${modeYes.status}: ${JSON.stringify(modeYes.body)}`);
    assert.strictEqual(modeYes.body.data.mode, 'KEEPSAKE');
    ok('mode keepsake enabled by owner');

    // GET state: stats must be zero-source (no faked originals).
    const st = await apiFetch(context, 'GET', `${pocketBase}`);
    assert.strictEqual(st.status, 200);
    assert.strictEqual(st.body.data.stats.photos, 0, 'no faked source photos');
    assert.strictEqual(st.body.data.stats.videos, 0, 'no faked source videos');
    ok('no fabricated source assets', st.body.data.stats);

    // Real letters request; record reply mode; source null not faked.
    const letterKey = addKey(`smoke-letter-${suffix}`);
    const letter = await apiFetch(context, 'POST', `${pocketBase}/letters`, { key: letterKey, body: { content: '我会按时休息' } });
    assert.strictEqual(letter.status, 200, `letter status ${letter.status}: ${JSON.stringify(letter.body)}`);
    const L = letter.body.data || letter.body;
    assert.ok(typeof L.replyContent === 'string' && L.replyContent.length > 0, 'letter reply non-empty');
    report.letter = { modelMode: L.modelMode, modelProvider: L.modelProvider, citedPostcardId: L.citedPostcardId };
    assert.ok(L.citedPostcardId === null || L.citedPostcardId === undefined || typeof L.citedPostcardId === 'string');
    ok('letter generated', { modelMode: L.modelMode });

    // Headless page check on mobile keepsake route.
    const page = await context.newPage();
    await page.goto(`${BASE}/mobile/pocket/keepsake?petId=${encodeURIComponent(pet.id)}`, { waitUntil: 'networkidle', timeout: 30000 });
    const header = page.locator('header').first();
    await header.waitFor({ state: 'visible', timeout: 15000 });
    const headerText = (await header.innerText()).replace(/\s+/g, '');
    assert.ok(headerText.includes('星海时光馆'), `header missing 星海时光馆: ${headerText.slice(0,80)}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.strictEqual(overflow, false, 'page horizontal overflow detected');
    const shotPath = path.join(OUT_DIR, `keepsake-390x844-${suffix.slice(0,8)}.png`);
    await page.screenshot({ path: shotPath, fullPage: true });
    report.shots.push(path.relative(process.cwd(), shotPath));
    ok('keepsake page renders', { overflow, shot: report.shots[0] });
    await page.close();

    // Switch back to POCKET and confirm keepsake records survive.
    const backKey = addKey(`smoke-mode-back-${suffix}`);
    const back = await apiFetch(context, 'PATCH', `${pocketBase}/mode`, { key: backKey, body: { mode: 'POCKET' } });
    assert.strictEqual(back.status, 200);
    assert.strictEqual(back.body.data.mode, 'POCKET');
    const st2 = await apiFetch(context, 'GET', `${pocketBase}`);
    assert.strictEqual(st2.status, 200);
    assert.ok(Array.isArray(st2.body.data.letters) && st2.body.data.letters.length >= 1, 'keepsake letter retained');
    assert.strictEqual(st2.body.data.letters[0].id, L.id, 'same keepsake letter retained');
    ok('keepsake records survive mode switch', { letterCount: st2.body.data.letters.length });
  } finally {
    await context.close();
    await browser.close();
  }
}

function writeResult() {
  fs.writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(report, null, 2));
}

async function run() {
  let failed = false;
  try {
    await main();
    report.finishedAt = new Date().toISOString();
    report.pass = !report.notReal && report.assertions.every((a) => a.pass);
    if (report.notReal) report.summary = `NOT_REAL: ${report.notReal}`;
    console.log(`[companion-smoke] pass=${report.pass} assertions=${report.assertions.length} -> ${path.join(OUT_DIR, 'result.json')}`);
    failed = !report.pass;
  } catch (err) {
    report.finishedAt = new Date().toISOString();
    report.pass = false;
    report.error = { message: String(err && err.message), stack: String(err && err.stack).split('\n').slice(0, 8) };
    console.error('[companion-smoke] FAILED', err && err.message);
    failed = true;
  } finally {
    // Cleanup: only our own pet (cascades twin/postcards/letters by schema) and tracked idempotency keys.
    // Never touch user A, its existing pets/orders, or audit usage logs.
    // Cleanup failure is a real failure, recorded into the report, not just a warning.
    try {
      const { petId, idempotencyKeys } = report.tracked || {};
      if (idempotencyKeys && idempotencyKeys.length && report.ownerId) {
        await prisma.idempotencyRecord.deleteMany({ where: { userId: report.ownerId, key: { in: idempotencyKeys } } });
      }
      if (petId) await prisma.pet.deleteMany({ where: { id: petId } });
    } catch (err) {
      report.pass = false;
      report.cleanupError = { message: String(err && err.message), stack: String(err && err.stack).split('\n').slice(0, 8) };
      report.assertions.push({ name: 'cleanup', pass: false, message: String(err && err.message) });
      console.error('[companion-smoke] cleanup FAILED', err && err.message);
      failed = true;
    }
    await prisma.$disconnect();
    try { writeResult(); } catch (e) { failed = true; console.error('[companion-smoke] failed writing result.json', e && e.message); }
  }
  // No process.exit here: set exitCode and let the event loop drain naturally.
  process.exitCode = failed ? 1 : 0;
}

run();
