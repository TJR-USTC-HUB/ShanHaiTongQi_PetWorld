import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";

/**
 * 第三条视频：全流程概览（20 秒）。6 个部分，每部分约 3.3 秒，顶部只显示当前功能名，每部分都是真实的操作过程（输入、点击、滚动）并带红框：
 *   发送需求（输入并发送）→ 建立档案（逐只确认两只猫的档案）→ 规划任务清单（滚动到针对宠物特性的计划）
 *   → 商家接单（宠托师勾选并接受）→ 跟踪进度（任务逐项提交、时间线打钩）→ 完成服务输出报告（报告与 AI 总结）。
 *   pnpm exec tsx scripts/demo-video-overview.ts [--base=http://127.0.0.1:3000] [--out=experiments/p8-demo]
 * 真实走完整个订单（主人 → 宠托师 → 主人），分三段录像；每个阶段在页面左上角用一种颜色的小色块标记，
 * ffmpeg 按颜色在视频里找到各阶段并拼接（不依赖时间）。需要本机有 ffmpeg。SHOTS=1 时逐个红框截图，检查红框是否框准。
 */
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const BASE = arg("base") ?? "http://127.0.0.1:3000";
const OUT = path.resolve(arg("out") ?? "experiments/p8-demo");
const FULL = path.resolve("docs/demo-assets/full-bowl.webp");
mkdirSync(OUT, { recursive: true });

const PROMPT = "帮我喂猫，我有两只小猫一只叫奶牛的奶牛猫，活泼爱玩，不要喂零食，一只叫年糕的中华田园猫性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感，明天中午12点喂食，服务1小时，预算80元";
const POINT = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let shot = 0;

/** 顶部只显示当前功能名（一行） */
async function title(page: Page, text: string) {
  await page.evaluate((text) => {
    let el = document.getElementById("demo-title");
    if (!el) {
      el = document.createElement("div"); el.id = "demo-title";
      el.style.cssText = "position:fixed;left:10px;right:10px;top:8px;z-index:99998;background:rgba(40,28,20,.93);color:#fff;padding:11px 12px;border-radius:16px;text-align:center;pointer-events:none;font:800 34px/1.2 system-ui;letter-spacing:2px";
      document.body.appendChild(el);
    }
    el.textContent = text;
  }, text);
}

/** 同步标记：左上角 8×8 像素的持久色块。第 k 个片段用第 k 种颜色，片段之间用蓝色；剪辑时在视频里按颜色找每个片段（不依赖墙钟时间，视频时间轴和实际时间会有偏差），并裁掉左/上 8 像素。 */
const MARKER_COLORS: Array<[number, number, number]> = [[255, 0, 255], [0, 255, 255], [255, 255, 0], [0, 255, 0], [255, 128, 0], [160, 0, 255], [255, 0, 100], [0, 160, 255]];
async function setMarker(page: Page, index: number) {
  await page.evaluate((color) => {
    let el = document.getElementById("demo-marker");
    if (!el) { el = document.createElement("div"); el.id = "demo-marker"; el.style.cssText = "position:fixed;left:0;top:0;width:8px;height:8px;z-index:2147483647;pointer-events:none"; document.body.appendChild(el); }
    el.style.background = color;
  }, index < 0 ? "rgb(0,0,255)" : `rgb(${MARKER_COLORS[index % MARKER_COLORS.length].join(",")})`);
  await sleep(450);
}
/** 从原始录像里找每种颜色最长的连续区间 = 对应的片段 */
function findSegments(rawFile: string): Array<{ start: number; end: number }> {
  const probe = spawnSync("ffmpeg", ["-v", "error", "-i", rawFile, "-vf", "crop=6:6:1:1,scale=1:1,fps=20", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const data = probe.stdout;
  const best: Array<{ start: number; end: number }> = MARKER_COLORS.map(() => ({ start: 0, end: -1 }));
  let current: { index: number; start: number; end: number } | null = null;
  const flush = () => { if (current && current.end - current.start > best[current.index].end - best[current.index].start) best[current.index] = { start: current.start, end: current.end }; current = null; };
  for (let offset = 0; offset + 2 < data.length; offset += 3) {
    const time = offset / 3 / 20; let found = -1; let foundDistance = 90;
    MARKER_COLORS.forEach((color, index) => { const distance = Math.hypot(data[offset] - color[0], data[offset + 1] - color[1], data[offset + 2] - color[2]); if (distance < foundDistance) { found = index; foundDistance = distance; } });
    if (found >= 0 && current && current.index === found) current.end = time;
    else { flush(); if (found >= 0) current = { index: found, start: time, end: time }; }
  }
  flush();
  return best.filter((run) => run.end - run.start >= 0.4);
}
let segmentCounter = -1;
const segment = async (page: Page, action: () => Promise<void>) => { segmentCounter += 1; await setMarker(page, segmentCounter); await action(); await setMarker(page, -1); await sleep(700); };

type Frame = { target: Locator; caption: string };
/** 红框（说明压在框的右上边）；scroll=false 不滚动（元素已在位）；quiet=true 不做安全区警告（如底部输入条） */
async function frames(page: Page, items: Frame[], ms: number, opts: { scroll?: boolean; rounded?: number; quiet?: boolean } = {}) {
  const boxes: Array<{ x: number; y: number; width: number; height: number; caption: string }> = [];
  for (const [index, item] of items.entries()) {
    if (opts.scroll !== false && index === 0) for (let attempt = 0; attempt < 3; attempt += 1) {
      await item.target.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "smooth" })); await sleep(450);
      const box = await item.target.boundingBox(); if (!box) break;
      const middle = box.y + Math.min(box.height, 400) / 2;
      if (Math.abs(middle - 400) > 6) { await page.evaluate((delta) => { const main = document.getElementById("main-content"); if (main) main.scrollBy({ top: delta, behavior: "smooth" }); }, middle - 400); await sleep(400); }
      const again = await item.target.boundingBox();
      if (again && again.y >= 110 && again.y + Math.min(again.height, 400) <= 690) break;
    }
    const box = await item.target.boundingBox();
    if (!box) { console.log(`  （没找到要圈的元素：${item.caption}）`); continue; }
    if (!opts.quiet) {
      const covered = await item.target.evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + Math.min(r.width / 2, 120), r.y + Math.min(r.height / 2, 20)); return !(hit && (el === hit || el.contains(hit))); });
      if (covered || box.y < 100) console.log(`  ⚠ 红框可能没框准（被遮挡或不在安全区）：${item.caption}（y=${Math.round(box.y)}, h=${Math.round(box.height)}, 遮挡=${covered}）`);
    }
    boxes.push({ ...box, caption: item.caption }); console.log(`  框：${item.caption}`);
  }
  await page.evaluate(({ boxes, rounded }) => {
    if (!document.getElementById("demo-style")) { const style = document.createElement("style"); style.id = "demo-style"; style.textContent = "@keyframes demo-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.015)}}"; document.head.appendChild(style); }
    for (const box of boxes) {
      const pad = 8;
      const ring = document.createElement("div"); ring.className = "demo-ring";
      ring.style.cssText = `position:fixed;z-index:99999;pointer-events:none;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.width + pad * 2}px;height:${box.height + pad * 2}px;border:5px solid #e60023;border-radius:${rounded ?? 22}px;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px rgba(230,0,35,.7);animation:demo-pulse 1s ease-in-out infinite`;
      const tag = document.createElement("div"); tag.className = "demo-ring";
      tag.style.cssText = `position:fixed;z-index:99999;pointer-events:none;right:${Math.max(6, window.innerWidth - (box.x + box.width) + 14)}px;top:${box.y > 130 ? box.y - pad - 22 : box.y + 10}px;max-width:300px;background:#e60023;color:#fff;font:700 15px/1.25 system-ui;padding:5px 10px;border-radius:9px;box-shadow:0 2px 8px rgba(0,0,0,.35)`;
      tag.textContent = box.caption; document.body.append(ring, tag);
    }
  }, { boxes, rounded: opts.rounded });
  await sleep(Math.min(ms, 450));
  if (process.env.SHOTS) { shot += 1; await page.screenshot({ path: path.join(OUT, `overview-shot-${String(shot).padStart(2, "0")}.png`) }); }
  await sleep(Math.max(0, ms - 450));
}
/** 擦掉红框（动作开始前） */
const clearFrames = (page: Page) => page.evaluate(() => document.querySelectorAll(".demo-ring").forEach((node) => node.remove()));

/** 在浏览器页面里发请求：生产构建的会话 cookie 带 Secure，只有浏览器页面（localhost）会带上 */
async function api<T>(page: Page, method: "get" | "post", url: string, data?: unknown): Promise<T> {
  const result = await page.evaluate(async ({ method, url, data }) => {
    const response = await fetch(url, { method: method.toUpperCase(), headers: { "content-type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { ok: response.ok, status: response.status, text: await response.text() };
  }, { method, url, data });
  if (!result.ok) throw new Error(`${method.toUpperCase()} ${url}: ${result.status} ${result.text.slice(0, 300)}`);
  return (JSON.parse(result.text) as { data: T }).data;
}
const uploadPhoto = (page: Page, taskId: string, imageBase64: string) => page.evaluate(async ({ id, imageBase64 }) => {
  const tokenResponse = await fetch(`/api/tasks/${id}/capture-token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const token = ((await tokenResponse.json()) as { data: { token: string } }).data.token;
  const bytes = Uint8Array.from(atob(imageBase64), (char) => char.charCodeAt(0));
  const form = new FormData(); form.append("file", new File([bytes], "bowl.webp", { type: "image/webp" })); form.append("evidenceRole", "SINGLE"); form.append("captureToken", token); form.append("idempotencyKey", `ov-${id}`); form.append("captureSource", "DEMO_UPLOAD");
  return (await fetch(`/api/tasks/${id}/evidences`, { method: "POST", body: form })).status;
}, { id: taskId, imageBase64 });

type Recorded = { raw: string; segments: Array<{ start: number; end: number }> };
/** 关闭录像，并从视频里找到各部分片段 */
async function finish(context: BrowserContext, page: Page, name: string): Promise<Recorded> {
  const video = page.video(); await context.close();
  const raw = video ? await video.path() : "";
  const target = path.join(OUT, `overview-${name}-raw.webm`); renameSync(raw, target); segmentCounter = -1;
  const segments = findSegments(target);
  console.log(`  ${name}：找到 ${segments.length} 个片段 ${segments.map((run) => `${run.start.toFixed(1)}-${run.end.toFixed(1)}`).join(" ")}`);
  return { raw: target, segments };
}

const newContext = (browser: Browser) => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "zh-CN", timezoneId: "Asia/Shanghai", geolocation: { latitude: 39.983, longitude: 116.307, accuracy: 30 }, permissions: ["geolocation"], recordVideo: { dir: OUT, size: { width: 390, height: 844 } } });
type TaskInfo = { id: string; code: string; title: string };

async function main() {
  const browser = await chromium.launch({ headless: true });
  const parts: Array<{ file: string; start: number; end: number }> = [];
  const take = (recorded: Recorded, index: number, seconds: number, skip = 0.3) => { const run = recorded.segments[index]; if (run) parts.push({ file: recorded.raw, start: run.start + skip, end: Math.min(run.end - 0.05, run.start + skip + seconds) }); else console.log(`  ⚠ 缺少第 ${index + 1} 个片段`); };

  // ———— 第一段（主人）：发送需求 → 建立档案 → 规划任务清单 → 补资料、选服务方、确认方案 ————
  console.log("▶ 主人：发送需求、建立档案、规划任务清单");
  const ownerContext = await newContext(browser); const owner = await ownerContext.newPage();
  const ownerPhone = `133${String(Date.now()).slice(-8)}`;
  await owner.goto(`${BASE}/login`);
  await owner.getByLabel("手机号", { exact: true }).fill(ownerPhone);
  await owner.getByLabel("验证码", { exact: true }).fill("246810");
  await owner.getByRole("button", { name: "进入山海同栖", exact: true }).click();
  await owner.waitForURL((url) => !/\/login/.test(url.pathname), { timeout: 30_000 });
  await owner.goto(`${BASE}/pet-world.html`);
  await owner.getByRole("button", { name: "发个需求" }).first().click();
  await owner.locator("#chat-input").waitFor();
  await setMarker(owner, -1);
  const main = owner.locator("#main-content");
  // ① 发送需求：输入一句话并点发送
  await segment(owner, async () => {
    await title(owner, "发送需求");
    await frames(owner, [{ target: owner.locator("#chat-input"), caption: "一句话说清需求" }], 150, { scroll: false, quiet: true });
    await owner.locator("#chat-input").click(); await owner.locator("#chat-input").pressSequentially(PROMPT, { delay: 7 });
    await clearFrames(owner);
    await frames(owner, [{ target: owner.getByRole("button", { name: "发送" }), caption: "发送" }], 500, { scroll: false, quiet: true });
    await owner.getByRole("button", { name: "发送" }).click(); await clearFrames(owner);
    await sleep(1100);
  });
  const cards = owner.locator("section.scrap-card").filter({ hasText: "宠物档案草稿" });
  await cards.nth(1).waitFor({ timeout: 90_000 });
  await owner.getByText("请在确认卡上选择服务地点").first().waitFor({ timeout: 30_000 });
  await sleep(600);
  // ② 建立档案：缩小后逐只确认两只猫（红框跟着走）
  await segment(owner, async () => {
    await title(owner, "建立档案");
    await main.evaluate((el) => { (el as HTMLElement).style.zoom = "0.55"; });
    await cards.nth(0).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await owner.evaluate(() => { const m = document.getElementById("main-content"); if (m) m.scrollTop -= 135; });
    await sleep(350);
    await frames(owner, [{ target: cards.nth(0), caption: "奶牛：活泼爱玩 · 不要喂零食" }], 700, { scroll: false });
    await clearFrames(owner);
    await owner.getByRole("button", { name: "确认这只宠物" }).first().click(); await sleep(650);
    await frames(owner, [{ target: cards.nth(0), caption: "年糕：怕生慢热 · 肠胃敏感" }], 700, { scroll: false });
    await clearFrames(owner);
    await owner.getByRole("button", { name: "确认这只宠物" }).first().click(); await sleep(700);
    await main.evaluate((el) => { (el as HTMLElement).style.zoom = ""; });
  });
  // 中间步骤（不进成片）：定位、建单
  const locate = owner.getByRole("button", { name: /使用当前位置/ }).first();
  await locate.scrollIntoViewIfNeeded(); await locate.click(); await sleep(3000);
  const create = owner.getByRole("button", { name: "确认需求并建单" });
  await create.scrollIntoViewIfNeeded(); await create.click();
  await owner.getByText("一页小小的约定").first().waitFor({ timeout: 120_000 });
  await owner.getByTestId("pet-group").first().waitFor({ timeout: 60_000 });
  await main.evaluate((el) => { el.scrollTop = 0; }); await sleep(800);
  // ③ 规划任务清单：滚动到针对宠物特性的个性化计划，红框逐条标出
  await segment(owner, async () => {
    await title(owner, "规划任务清单");
    for (const [pattern, caption] of [[/主人禁忌：不要喂零食/, "奶牛：喂食任务 · 不要喂零食"], [/肠胃敏感：不换粮/, "年糕：肠胃敏感不换粮 · 怕生保持距离"]] as const) {
      const node = main.getByText(pattern).first();
      if (await node.count()) { await clearFrames(owner); await frames(owner, [{ target: node, caption }], 1250, { rounded: 24 }); } else console.log(`  （没找到：${caption}）`);
    }
    await clearFrames(owner);
  });
  // 续接（不进成片）：补资料、选全能宠托师、确认方案
  const form = owner.locator("#owner-details-form");
  await form.scrollIntoViewIfNeeded(); await sleep(500);
  for (const name of ["suppliesLocation", "foodBrand", "emergencyPlan"]) { const chip = owner.getByTestId(`chips-${name}`).getByRole("button").first(); if (await chip.count()) { await chip.scrollIntoViewIfNeeded(); await chip.click(); await sleep(400); } }
  const terms = form.locator('select[name="cancellationTerms"]');
  if (await terms.count()) { await terms.selectOption({ index: 1 }); await sleep(400); }
  await form.getByRole("button", { name: "保存资料并生成新方案" }).click(); await sleep(6000);
  const pick = owner.locator(".sitter-card").filter({ hasText: "山野" }).getByTestId("sitter-select");
  await pick.first().scrollIntoViewIfNeeded(); await pick.first().click(); await sleep(4500);
  const boxes = owner.locator("#owner-confirm input[type=checkbox]");
  for (let index = 0; index < await boxes.count(); index += 1) { await boxes.nth(index).scrollIntoViewIfNeeded(); await boxes.nth(index).check().catch(() => undefined); await sleep(300); }
  const confirm = owner.getByRole("button", { name: "确认报价与照护方案" });
  await confirm.scrollIntoViewIfNeeded();
  if (!(await confirm.isEnabled())) throw new Error("确认方案按钮仍不可点，订单无法续接");
  await confirm.click(); await sleep(3500);
  const orderId = await owner.evaluate(async () => { const response = await fetch("/api/orders"); const body = await response.json(); return (body.data?.orders ?? [])[0]?.id as string; });
  if (!orderId) throw new Error("没有取到订单号");
  console.log(`  订单已确认：${orderId}`);
  const ownerRec = await finish(ownerContext, owner, "owner");
  take(ownerRec, 0, 3.0, 0.2); take(ownerRec, 1, 3.2, 0.2); take(ownerRec, 2, 3.0, 0.2);

  // ———— 第二段（宠托师）：商家接单 → 跟踪进度 ————
  console.log("▶ 宠托师：接单、跟踪进度");
  const sitterContext = await newContext(browser); const sitter = await sitterContext.newPage();
  await sitter.goto(`${BASE}/login`); await api(sitter, "post", "/api/auth/demo", { demoKey: "C" });
  await sitter.goto(`${BASE}/pet-world.html`);
  await sitter.waitForFunction(() => typeof (window as unknown as { toggleRole?: unknown }).toggleRole === "function");
  await sitter.evaluate(async () => { await (window as unknown as { toggleRole: () => Promise<void> }).toggleRole(); }); await sleep(2500);
  await sitter.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("tasks")); await sleep(1500);
  const orderButton = sitter.locator(`button[onclick*="${orderId}"]`).first();
  await orderButton.waitFor({ timeout: 60_000 });
  await setMarker(sitter, -1);
  // ④ 商家接单：点开订单 → 勾选两项确认 → 接受任务
  await segment(sitter, async () => {
    await title(sitter, "商家接单");
    await sitter.locator("#main-content").evaluate((el) => { el.scrollTop = 0; });
    await frames(sitter, [{ target: orderButton, caption: "新订单待接单" }], 600, { scroll: false });
    await clearFrames(sitter); await orderButton.click(); await sleep(700);
    const consents = sitter.locator("#main-content input[type=checkbox]");
    const total = await consents.count();
    for (let index = 0; index < total; index += 1) { await consents.nth(index).scrollIntoViewIfNeeded(); await consents.nth(index).check().catch(() => undefined); await sleep(120); }
    const accept = sitter.locator("#sitter-accept-button");
    await frames(sitter, [{ target: accept, caption: "确认个性化方案并接单" }], 600);
    await clearFrames(sitter);
    if (await accept.isEnabled()) await accept.click(); else console.log("  ⚠ 接单按钮仍不可点");
    await sitter.getByText("已接单").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(300);
  });
  // 出发、签到（不录）；其余任务先提交；喂食任务上传满碗照片
  const prepContext = await browser.newContext(); const prep = await prepContext.newPage();
  await prep.goto(`${BASE}/login`); await api(prep, "post", "/api/auth/demo", { demoKey: "C" });
  const orderInfo = await api<{ order: { visitsV13: Array<{ id: string; tasks: TaskInfo[] }> } }>(prep, "get", `/api/orders/${orderId}`);
  const visit = orderInfo.order.visitsV13[0];
  await api(prep, "post", `/api/visits/${visit.id}/depart`, POINT);
  await api(prep, "post", `/api/visits/${visit.id}/check-in`, POINT);
  const imageBase64 = readFileSync(FULL).toString("base64");
  const submit = async (task: TaskInfo) => api(prep, "post", `/api/tasks/${task.id}/submission`, { ...(task.code === "FEED" ? { amountG: 40 } : task.code === "OBSERVE" ? { observation: "状态正常，精神好，食欲正常" } : {}), idempotencyKey: `ov-s-${task.id}` });
  const working = visit.tasks.filter((task) => task.code !== "CHECKIN" && task.code !== "CHECKOUT");
  const live = working.filter((task) => task.code !== "FEED").slice(0, 2);   // 这两项在视频里逐项提交（提交本身较慢，不录等待），其余提前提交
  for (const task of working) {
    if (live.includes(task)) continue;
    if (task.code === "FEED") { const status = await uploadPhoto(prep, task.id, imageBase64); if (status >= 300) console.log(`  ⚠ 上传喂食照片失败：${status}`); }
    await submit(task);
  }
  await sitter.evaluate(() => (window as unknown as { PetWorldSitter: { retry: () => void } }).PetWorldSitter.retry());
  await sitter.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("line"));
  await sitter.locator("[data-task-card]").first().waitFor({ timeout: 60_000 });
  await sitter.locator("#main-content").evaluate((el) => { el.scrollTop = 0; }); await sleep(600);
  // ⑤ 跟踪进度：任务逐项提交，时间线逐项打钩。提交要等 AI 核验、较慢：等待的时间不进成片，
  //    每项录两小段——“框住这一项”和“提交完成后这一项变 ✓”
  for (const task of live) {
    const row = sitter.locator(`[data-task-card="${task.id}"]`);
    await segment(sitter, async () => {
      await title(sitter, "跟踪进度");
      await frames(sitter, [{ target: row, caption: "提交任务记录" }], 700, { scroll: true, quiet: true });
      await clearFrames(sitter);
    });
    await submit(task);
    await segment(sitter, async () => {
      await title(sitter, "跟踪进度");
      await sitter.evaluate(() => (window as unknown as { PetWorldSitter: { retry: () => void } }).PetWorldSitter.retry());
      await sleep(500);
      await frames(sitter, [{ target: row, caption: "已提交 · 时间线打钩" }], 800, { scroll: false, quiet: true });
      await clearFrames(sitter);
    });
  }
  // 其余任务核验没通过的由主人确认（以主人为准），再签退生成报告（不录）
  const ownerApiContext = await browser.newContext(); const ownerApi = await ownerApiContext.newPage();
  await ownerApi.goto(`${BASE}/login`); await api(ownerApi, "post", "/api/auth/login", { phone: ownerPhone, code: "246810" });
  const afterView = await api<{ order: { visitsV13: Array<{ tasks: Array<{ id: string; code: string; fulfillmentState: string; issues?: Array<{ status: string }> }> }> } }>(ownerApi, "get", `/api/orders/${orderId}`);
  for (const task of afterView.order.visitsV13[0]?.tasks ?? []) {
    if (task.code === "CHECKIN" || task.code === "CHECKOUT") continue;
    const failing = ["INSUFFICIENT", "INCONSISTENT", "HUMAN_REVIEW"].includes(task.fulfillmentState) || (task.issues ?? []).some((issue) => issue.status !== "RESOLVED");
    if (failing) await api(ownerApi, "post", `/api/tasks/${task.id}/owner-confirm`, { note: "已核对，服务到位" }).catch((error) => console.log(`  （确认任务失败：${String(error).slice(0, 80)}）`));
  }
  await ownerApiContext.close();
  await api(prep, "post", `/api/visits/${visit.id}/check-out`, POINT);
  const sitterRec = await finish(sitterContext, sitter, "sitter");
  take(sitterRec, 0, 4.4, 0.2); [1, 2, 3, 4].forEach((index) => take(sitterRec, index, index % 2 === 1 ? 1.2 : 1.1, 0.4));
  await prepContext.close();

  // ———— 第三段（主人）：完成服务，输出报告与 AI 总结 ————
  console.log("▶ 主人：完成服务输出报告");
  const reportContext = await newContext(browser); const report = await reportContext.newPage();
  await report.goto(`${BASE}/login`); await api(report, "post", "/api/auth/login", { phone: ownerPhone, code: "246810" });
  await report.goto(`${BASE}/pet-world.html?orderId=${orderId}`);
  await report.waitForFunction(() => typeof (window as unknown as { navigateTo?: unknown }).navigateTo === "function");
  await sleep(3000);
  await setMarker(report, -1);
  // ⑥ 完成服务输出报告：进入报告页，红框标出 AI 总结，再滚到逐项完成情况
  await segment(report, async () => {
    await title(report, "完成服务，输出报告");
    await report.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("report"));
    const kraft = report.locator(".scrap-card-kraft").first();
    await kraft.waitFor({ timeout: 60_000 });
    await report.locator("#main-content").evaluate((el) => { el.scrollTop = 0; }); await sleep(500);
    const summary = kraft.locator("p.mb-3").first();
    if (await summary.count()) await frames(report, [{ target: summary, caption: "AI 总结本次服务" }], 1300); else console.log("  （没找到 AI 总结）");
    await clearFrames(report);
    const done = kraft.getByText(/今天做了这些事/).first();
    if (await done.count()) await frames(report, [{ target: done, caption: "逐项任务完成情况" }], 1300);
    await clearFrames(report);
  });
  await sleep(500);
  const reportRec = await finish(reportContext, report, "report");
  take(reportRec, 0, 3.0, 0.2);
  await browser.close();

  // ———— 剪辑拼接 ————
  if (parts.length < 9) { console.log(`片段只有 ${parts.length} 个（需要 9 个），无法拼接，保留各段原始录像`); return; }
  const files = [...new Set(parts.map((part) => part.file))];
  const filter = parts.map((part, index) => `[${files.indexOf(part.file)}:v]trim=start=${part.start.toFixed(2)}:end=${part.end.toFixed(2)},setpts=PTS-STARTPTS[v${index}]`).join(";")
    + `;${parts.map((_, index) => `[v${index}]`).join("")}concat=n=${parts.length}:v=1:a=0,crop=iw-8:ih-8:8:8,scale=540:1168:flags=lanczos,fps=30[out]`;
  const output = path.join(OUT, "p8-overview-20s.mp4");
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...files.flatMap((file) => ["-i", file]), "-filter_complex", filter, "-map", "[out]", "-c:v", "libx264", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output], { stdio: "inherit" });
  console.log(result.status === 0 ? `成片：${output}（约 ${parts.reduce((sum, part) => sum + part.end - part.start, 0).toFixed(1)} 秒）` : "ffmpeg 剪辑失败");
}

main().catch((error) => { console.error(error); process.exit(1); });
