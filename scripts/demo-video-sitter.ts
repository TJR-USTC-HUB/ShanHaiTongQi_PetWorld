import { chromium, type Locator, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import path from "node:path";

/**
 * 录制并剪辑 P8 宠托师端演示视频（约 20 秒，接着 P8 上一条的两只猫订单）：
 *   上传结果（空碗照片）→ 识别问题（AI 提醒：空碗，尚未喂食）→ 请求补正（重新拍满碗）→ 通过 → 订单完成。
 *   pnpm exec tsx scripts/demo-video-sitter.ts [--base=http://127.0.0.1:3000] [--out=experiments/p8-demo]
 * 准备阶段（不录）：用接口建好两只猫的订单、主人确认、宠托师接单、出发签到、提交其余任务，只留“奶牛的喂食任务”给视频里做。
 * 成片：只留要展示的片段（页面里闪品红小方块做同步标记，ffmpeg 按标记剪辑），需要本机有 ffmpeg。SHOTS=1 时逐个红框截图自检。
 */
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const BASE = arg("base") ?? "http://127.0.0.1:3000";
const OUT = path.resolve(arg("out") ?? "experiments/p8-demo");
const EMPTY = path.resolve("docs/demo-assets/empty-bowl.png");
const FULL = path.resolve("docs/demo-assets/full-bowl.webp");
mkdirSync(OUT, { recursive: true });

const PROMPT = "帮我喂猫，明天中午12点喂食，服务1小时，预算80元，在海淀区。";
const POINT = { latitude: 39.983, longitude: 116.307, accuracyM: 12 };
const STAGES = ["上传结果", "识别问题", "请求补正"];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let shot = 0;

/** 在浏览器页面里发请求：生产构建的会话 cookie 带 Secure，Playwright 的接口客户端在 http 下不会带上它，浏览器页面（localhost）会。 */
async function api<T>(page: Page, method: "get" | "post", url: string, data?: unknown): Promise<T> {
  const result = await page.evaluate(async ({ method, url, data }) => {
    const response = await fetch(url, { method: method.toUpperCase(), headers: { "content-type": "application/json" }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { ok: response.ok, status: response.status, text: await response.text() };
  }, { method, url, data });
  if (!result.ok) throw new Error(`${method.toUpperCase()} ${url}: ${result.status} ${result.text.slice(0, 300)}`);
  return (JSON.parse(result.text) as { data: T }).data;
}

type Setup = { orderId: string; visitId: string; feedTask: { id: string; code: string; title: string }; owner: Page; sitter: Page; ownerContext: import("@playwright/test").BrowserContext; sitterContext: import("@playwright/test").BrowserContext };

/** 宠托师接单 → 出发 → 签到 → 其余任务都按正常填写提交（不录），只留奶牛的喂食任务给视频里做。 */
async function sitterSide(owner: Page, sitter: Page, orderId: string) {
  const view = await api<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number }; status: string } }>(sitter, "get", `/api/orders/${orderId}`);
  const review = view.order.contractReview;
  const consent = { contractId: review.current.contractId, contractHash: review.current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true };
  const accepted = await api<{ visit: { id: string }; tasks: Array<{ id: string; code: string; title: string }> }>(sitter, "post", `/api/orders/${orderId}/provider-accept`, consent);
  await api(sitter, "post", `/api/visits/${accepted.visit.id}/depart`, POINT);
  await api(sitter, "post", `/api/visits/${accepted.visit.id}/check-in`, POINT);
  const feedTask = accepted.tasks.find((task) => task.code === "FEED" && /奶牛/.test(task.title));
  if (!feedTask) throw new Error(`没有找到奶牛的喂食任务：${accepted.tasks.map((task) => task.title).join("、")}`);
  for (const task of accepted.tasks) {
    if (task.id === feedTask.id || task.code === "CHECKIN" || task.code === "CHECKOUT") continue;
    const body = task.code === "FEED" ? { amountG: 40 } : task.code === "OBSERVE" ? { observation: "状态正常，精神好，食欲正常" } : {};
    await api(sitter, "post", `/api/tasks/${task.id}/submission`, { ...body, idempotencyKey: `sv-${task.id}` });
  }
  void owner;
  return { visitId: accepted.visit.id, feedTask };
}

/** 续接上一条视频（主人端）建好并确认的订单；没有记录时才自己新建一个两只猫的订单。 */
async function prepare(browser: import("@playwright/test").Browser): Promise<Setup> {
  const ownerContext = await browser.newContext(); const sitterContext = await browser.newContext();
  const owner = await ownerContext.newPage(); const sitter = await sitterContext.newPage();
  await owner.goto(`${BASE}/login`); await sitter.goto(`${BASE}/login`);
  await api(sitter, "post", "/api/auth/demo", { demoKey: "C" });
  const statePath = path.join(OUT, "last-order.json");
  if (existsSync(statePath) && !process.argv.includes("--new")) {
    const saved = JSON.parse(readFileSync(statePath, "utf8")) as { orderId: string; ownerPhone: string };
    await api(owner, "post", "/api/auth/login", { phone: saved.ownerPhone, code: "246810" });
    console.log(`  续接主人端视频里建好的订单 ${saved.orderId}`);
    const side = await sitterSide(owner, sitter, saved.orderId);
    return { orderId: saved.orderId, ...side, owner, sitter, ownerContext, sitterContext };
  }
  await api(owner, "post", "/api/auth/login", { phone: `134${String(Date.now()).slice(-8)}`, code: "246810" });
  const milk = (await api<{ pet: { id: string } }>(owner, "post", "/api/pets", { name: "奶牛", species: "猫", profile: { color: "奶牛", personality: "活泼爱玩", taboos: "不要喂零食" } })).pet;
  await api(owner, "post", "/api/pets", { name: "年糕", species: "猫", profile: { personality: "怕生、慢热", diet: "定时喂食、多喝水", careNotes: "熟悉环境后更放松", healthNotes: "肠胃敏感" } });
  const conversationId = (await api<{ conversation: { conversationId: string } }>(owner, "post", "/api/conversations", {})).conversation.conversationId;
  await api(owner, "post", `/api/conversations/${conversationId}/messages`, { messageId: `sv-${Date.now()}`, message: PROMPT });
  const orderId = (await api<{ order: { id: string } }>(owner, "post", "/api/orders/from-conversation", { conversationId, petId: milk.id })).order.id;
  await api(owner, "post", `/api/orders/${orderId}/contract`, { action: "update_details", details: {
    serviceType: "PET_HOME_VISIT", preferredStart: "2030-01-02T12:00:00+08:00", preferredEnd: "2030-01-02T13:00:00+08:00", district: "海淀区", budgetCents: 8000,
    suppliesLocation: "客厅收纳柜", emergencyPlan: "异常联系主人；失联时联系平台人工", cancellationTerms: "服务开始前可申请取消，经双方确认后不收取模拟服务费", foodBrand: "家里现有的主粮",
  } });
  const candidates = await api<{ candidates: Array<{ providerId: string; providerName: string }> }>(owner, "get", `/api/orders/${orderId}/candidates`);
  const candidate = candidates.candidates.find((item) => item.providerName === "山野照护示例店");
  if (!candidate) throw new Error("没有找到“山野照护示例店”（先 pnpm db:seed）");
  await api(owner, "post", `/api/orders/${orderId}/select-provider`, { providerId: candidate.providerId });
  const proposed = await api<{ order: { contractReview: { current: { contractId: string; contractHash: string }; quoteCents: number; blockingReasons?: string[] } } }>(owner, "get", `/api/orders/${orderId}`);
  const review = proposed.order.contractReview;
  if (review.blockingReasons?.length) throw new Error(`协议还不能确认：${review.blockingReasons.join("；")}`);
  await api(owner, "post", `/api/orders/${orderId}/contract`, { action: "approve", contractId: review.current.contractId, contractHash: review.current.contractHash, quoteCents: review.quoteCents, acceptQuote: true, acceptCancellationTerms: true });
  const side = await sitterSide(owner, sitter, orderId);
  return { orderId, ...side, owner, sitter, ownerContext, sitterContext };
}

async function banner(page: Page, stage: number) {
  await page.evaluate(({ stage, names }) => {
    let el = document.getElementById("demo-banner");
    if (!el) {
      el = document.createElement("div"); el.id = "demo-banner";
      el.style.cssText = "position:fixed;left:8px;right:8px;top:8px;z-index:99998;background:rgba(40,28,20,.92);padding:7px 8px;border-radius:14px;display:flex;gap:6px;justify-content:center;pointer-events:none;font:700 16px/1.2 system-ui";
      document.body.appendChild(el);
    }
    el.innerHTML = names.map((name: string, index: number) => `<span style="padding:5px 10px;border-radius:10px;${index === stage ? "background:#e60023;color:#fff" : "color:#bfb2a6;background:rgba(255,255,255,.08)"}">${index + 1} ${name}</span>`).join("");
  }, { stage, names: STAGES });
}

const MARKER_COLORS: Array<[number, number, number]> = [[255, 0, 255], [0, 255, 255], [255, 255, 0], [0, 255, 0], [255, 128, 0], [160, 0, 255], [255, 0, 100], [0, 160, 255]];
/** 同步标记：左上角 8×8 像素的持久色块。第 k 个片段用第 k 种颜色，片段之间用蓝色；剪辑时在视频里按颜色找每个片段（不依赖墙钟时间，视频时间轴和实际时间会有偏差），并裁掉左/上 8 像素。 */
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
    const time = offset / 3 / 20; let found = -1;
    MARKER_COLORS.forEach((color, index) => { const distance = Math.hypot(data[offset] - color[0], data[offset + 1] - color[1], data[offset + 2] - color[2]); if (distance < 90 && (found < 0 || distance < Math.hypot(data[offset] - MARKER_COLORS[found][0], data[offset + 1] - MARKER_COLORS[found][1], data[offset + 2] - MARKER_COLORS[found][2]))) found = index; });
    if (found >= 0 && current && current.index === found) current.end = time;
    else { flush(); if (found >= 0) current = { index: found, start: time, end: time }; }
  }
  flush();
  return best.filter((run) => run.end - run.start >= 0.4);
}
let segmentCounter = -1;
const segment = async (page: Page, action: () => Promise<void>) => { segmentCounter += 1; await setMarker(page, segmentCounter); await action(); await setMarker(page, -1); await sleep(700); };

type Frame = { target: Locator; caption: string };
/** 红框（带红色说明，说明压在框的右上边）；先滚到安全区并校验没被遮挡 */
async function frames(page: Page, items: Frame[], ms: number) {
  const boxes: Array<{ x: number; y: number; width: number; height: number; caption: string }> = [];
  for (const [index, item] of items.entries()) {
    if (index === 0) for (let attempt = 0; attempt < 3; attempt += 1) {
      await item.target.evaluate((el) => el.scrollIntoView({ block: "center" })); await sleep(300);
      const box = await item.target.boundingBox(); if (!box) break;
      const middle = box.y + Math.min(box.height, 400) / 2;
      if (Math.abs(middle - 400) > 6) { await page.evaluate((delta) => { const main = document.getElementById("main-content"); if (main) main.scrollTop += delta; }, middle - 400); await sleep(300); }
      const again = await item.target.boundingBox();
      if (again && again.y >= 110 && again.y + Math.min(again.height, 400) <= 690) break;
    }
    const box = await item.target.boundingBox();
    if (!box) { console.log(`  （没找到要圈的元素：${item.caption}）`); continue; }
    const covered = await item.target.evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + Math.min(r.width / 2, 120), r.y + Math.min(r.height / 2, 20)); return !(hit && (el === hit || el.contains(hit))); });
    if (covered || box.y < 100) console.log(`  ⚠ 红框可能没框准（被遮挡或不在安全区）：${item.caption}（y=${Math.round(box.y)}, h=${Math.round(box.height)}, 遮挡=${covered}）`);
    boxes.push({ ...box, caption: item.caption }); console.log(`  框：${item.caption}`);
  }
  await page.evaluate((boxes) => {
    if (!document.getElementById("demo-style")) { const style = document.createElement("style"); style.id = "demo-style"; style.textContent = "@keyframes demo-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.015)}}"; document.head.appendChild(style); }
    for (const box of boxes) {
      const pad = 8;
      const ring = document.createElement("div"); ring.className = "demo-ring";
      ring.style.cssText = `position:fixed;z-index:99999;pointer-events:none;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.width + pad * 2}px;height:${box.height + pad * 2}px;border:5px solid #e60023;border-radius:22px;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px rgba(230,0,35,.7);animation:demo-pulse 1s ease-in-out infinite`;
      const tag = document.createElement("div"); tag.className = "demo-ring";
      tag.style.cssText = `position:fixed;z-index:99999;pointer-events:none;right:${Math.max(6, window.innerWidth - (box.x + box.width) + 14)}px;top:${box.y > 130 ? box.y - pad - 22 : box.y + 10}px;max-width:300px;background:#e60023;color:#fff;font:700 15px/1.25 system-ui;padding:5px 10px;border-radius:9px;box-shadow:0 2px 8px rgba(0,0,0,.35)`;
      tag.textContent = box.caption; document.body.append(ring, tag);
    }
  }, boxes);
  await sleep(Math.min(ms, 700));
  if (process.env.SHOTS) { shot += 1; await page.screenshot({ path: path.join(OUT, `sitter-shot-${String(shot).padStart(2, "0")}.png`) }); }
  await sleep(Math.max(0, ms - 700));
  await page.evaluate(() => document.querySelectorAll(".demo-ring").forEach((node) => node.remove()));
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  console.log("▶ 准备订单（不录）");
  const ctx = await prepare(browser);
  console.log(`  订单 ${ctx.orderId}，演示任务 ${ctx.feedTask.title}`);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "zh-CN", timezoneId: "Asia/Shanghai", recordVideo: { dir: OUT, size: { width: 390, height: 844 } } });
  const page = await context.newPage();
  try {
    await page.goto(`${BASE}/login`);
    await api(page, "post", "/api/auth/demo", { demoKey: "C" });
    await page.goto(`${BASE}/pet-world.html`);
    await page.waitForFunction(() => typeof (window as unknown as { toggleRole?: unknown }).toggleRole === "function");
    await page.evaluate(async () => { await (window as unknown as { toggleRole: () => Promise<void> }).toggleRole(); });
    await sleep(2000);
    await page.evaluate((id) => { (window as unknown as { PetWorldSitter: { openOrder: (id: string) => void } }).PetWorldSitter.openOrder(id); }, ctx.orderId);
    await sleep(2500);
    await page.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("line"));
    const card = page.locator("[data-task-card]").filter({ hasText: "喂猫1" }).first();
    await card.waitFor({ timeout: 60_000 });
    await banner(page, 0);
    await card.evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.evaluate(() => { const m = document.getElementById("main-content"); if (m) m.scrollTop -= 130; });
    await sleep(800);
    const input = card.locator('input[type=file][accept^="image/jpeg"]');

    // —— ① 上传结果：选空碗照片 ——
    console.log("▶ ① 上传结果");
    await segment(page, async () => {
      await banner(page, 0);
      await frames(page, [{ target: card.getByText("从相册选图（演示）").first(), caption: "上传服务结果照片" }], 1500);
      await input.setInputFiles(EMPTY);
      await sleep(1700);   // 画面上显示“正在上传并核验”
    });
    // 等 AI 核验（不进成片）
    const verification = card.locator("[data-verification]");
    await verification.waitFor({ timeout: 90_000 });
    await card.getByText(/待处理/).first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(600);

    // —— ② 识别问题：红框框出 AI 的提醒 ——
    console.log("▶ ② 识别问题");
    await segment(page, async () => {
      await banner(page, 1);
      const issue = card.getByText(/待处理/).first();
      const items: Frame[] = [{ target: verification, caption: "AI 提醒：照片里是空碗，尚未喂食" }];
      if (await issue.count()) items.push({ target: issue, caption: "AI 要求补正：拍盛好食物的碗" }); else console.log("  （没找到“待处理”补正提示）");
      await frames(page, [items[0]], 2600);
      if (items[1]) await frames(page, [items[1]], 2200);
    });

    // —— ③ 请求补正：重新拍满碗，AI 通过 ——
    console.log("▶ ③ 请求补正");
    await segment(page, async () => {
      await banner(page, 2);
      await input.setInputFiles(FULL);
      await sleep(1800);
    });
    await page.waitForFunction(() => /证据与任务要求相符|与任务要求相符/.test(document.body.innerText), undefined, { timeout: 90_000 }).catch(() => console.log("  ⚠ 没等到“相符”结果"));
    await sleep(600);
    await segment(page, async () => {
      await banner(page, 2);
      await frames(page, [{ target: card.locator("[data-verification]").first(), caption: "AI 通过：识别到食物，核验通过" }], 4200);
    });

    // —— 其余照常：填喂食量、提交任务；签退；主人验收（不录）——
    const amount = card.locator('input[type=number]').first();
    if (await amount.count()) await amount.fill("40");
    await card.getByRole("button", { name: "提交任务记录" }).click();
    await page.getByText("任务记录已提交").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    await api(ctx.sitter, "post", `/api/visits/${ctx.visitId}/check-out`, POINT);
    const report = await api<{ report: { id: string } }>(ctx.owner, "get", `/api/orders/${ctx.orderId}/reports/latest`);
    await api(ctx.owner, "post", `/api/reports/${report.report.id}/accept`, {});
    await page.evaluate(() => (window as unknown as { navigateTo: (name: string) => void; PetWorldSitter: { retry: () => void } }).PetWorldSitter.retry());
    await page.evaluate(() => (window as unknown as { navigateTo: (name: string) => void }).navigateTo("tasks"));
    await page.getByText("已完成").first().waitFor({ timeout: 30_000 });
    await sleep(800);

    // —— 订单完成 ——
    console.log("▶ 订单完成");
    await segment(page, async () => {
      await banner(page, 2);
      const done = page.getByText("已完成").first();
      await frames(page, [{ target: done, caption: "订单完成" }], 3000);
    });
    await sleep(1200);
  } catch (error) {
    console.error("录制出错：", error);
    try { console.error("当时页面：", (await page.locator("#main-content").innerText()).slice(0, 500).replace(/\n+/g, " | ")); await page.screenshot({ path: path.join(OUT, "sitter-error.png") }); } catch { /* 页面已关闭 */ }   // finally 里有 return，不在这里打印的话错误会被吞掉
  } finally {
    const video = page.video();
    await context.close(); await ctx.ownerContext.close(); await ctx.sitterContext.close(); await browser.close();
    const raw = video ? await video.path() : "";
    if (!raw) return;
    const rawTarget = path.join(OUT, "p8-sitter-raw.webm"); renameSync(raw, rawTarget);
    console.log(`原始录像：${rawTarget}`);
    // —— 剪辑：品红标记两两成对（片段 = 成对标记之间）——
    const segments = findSegments(rawTarget);
    console.log(`找到 ${segments.length} 个片段：${segments.map((run) => `${run.start.toFixed(1)}-${run.end.toFixed(1)}`).join(" ")}`);
    // 每个片段留的最长时间（秒），让成片总长约 20 秒
    const caps = [3.6, 6.4, 2.6, 4.6, 3.2];
    const parts = segments.map((run, index) => ({ s: run.start + 0.05, e: Math.min(run.end - 0.05, run.start + 0.05 + (caps[index] ?? 4)) }));
    if (parts.length < 5) { console.log("同步片段不足 5 个，无法剪辑（保留原始录像）"); return; }
    const filter = parts.map((part, index) => `[0:v]trim=start=${part.s.toFixed(2)}:end=${part.e.toFixed(2)},setpts=PTS-STARTPTS[v${index}]`).join(";")
      + `;${parts.map((_, index) => `[v${index}]`).join("")}concat=n=${parts.length}:v=1:a=0,crop=iw-8:ih-8:8:8,scale=540:1168:flags=lanczos,fps=30[out]`;
    const output = path.join(OUT, "p8-sitter-20s.mp4");
    const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", rawTarget, "-filter_complex", filter, "-map", "[out]", "-c:v", "libx264", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output], { stdio: "inherit" });
    console.log(result.status === 0 ? `成片：${output}（约 ${parts.reduce((sum, part) => sum + part.e - part.s, 0).toFixed(1)} 秒）` : "ffmpeg 剪辑失败");
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
