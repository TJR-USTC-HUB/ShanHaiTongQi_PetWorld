import { chromium, type Locator, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * 录制并剪辑 P8 演示视频（约 20 秒）：输入需求 → 完善档案 → 个性化方案。
 *   pnpm exec tsx scripts/demo-video-p8.ts [--base=http://127.0.0.1:3000] [--out=experiments/p8-demo]
 * 流程：真实跑一遍（等 AI 的时间很长），脚本记下各阶段的时间点，再用 ffmpeg 只截取要展示的片段并加速输入，
 * 拼成 ~20 秒的 mp4（需要本机有 ffmpeg）。SHOTS=1 时每个红框截一张图，用来检查红框是否框准。
 */
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const BASE = arg("base") ?? "http://127.0.0.1:3000";
const OUT = path.resolve(arg("out") ?? "experiments/p8-demo");
mkdirSync(OUT, { recursive: true });

// 演示提示词：两只猫各写各的特征，规划才会不一样（奶牛活泼爱玩、不要喂零食；年糕怕生慢热、肠胃敏感）
const PROMPT = "帮我喂猫，我有两只小猫一只叫奶牛的奶牛猫，活泼爱玩，不要喂零食，一只叫年糕的中华田园猫性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感，明天中午12点喂食，服务1小时，预算80元";

let shot = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const STAGES = ["输入需求", "完善档案", "个性化方案"];

/** 顶部三段标题：当前阶段高亮 */
async function banner(page: Page, stage: number) {
  await page.evaluate(({ stage, names }) => {
    let el = document.getElementById("demo-banner");
    if (!el) {
      el = document.createElement("div"); el.id = "demo-banner";
      el.style.cssText = "position:fixed;left:8px;right:8px;top:8px;z-index:99998;background:rgba(40,28,20,.92);padding:7px 8px;border-radius:14px;display:flex;gap:6px;justify-content:center;pointer-events:none;font:700 15px/1.2 system-ui";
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

type Frame = { target: Locator; caption: string };
/** 同时画几个红框（每个框带一条说明），停 ms 毫秒；先滚到安全区并校验没被遮挡 */
async function frames(page: Page, items: Frame[], ms: number, opts: { rounded?: number; scroll?: boolean; inside?: boolean } = {}) {
  const boxes: Array<{ x: number; y: number; width: number; height: number; caption: string }> = [];
  for (const [index, item] of items.entries()) {
    if (opts.scroll !== false && index === 0) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await item.target.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await sleep(300);
        const box = await item.target.boundingBox();
        if (!box) break;
        const middle = box.y + Math.min(box.height, 400) / 2;
        if (Math.abs(middle - 400) > 6) { await page.evaluate((delta) => { const main = document.getElementById("main-content"); if (main) main.scrollTop += delta; }, middle - 400); await sleep(300); }
        const again = await item.target.boundingBox();
        if (again && again.y >= 110 && again.y + Math.min(again.height, 400) <= 690) break;
      }
    }
    const box = await item.target.boundingBox();
    if (!box) { console.log(`  （没找到要圈的元素：${item.caption}）`); continue; }
    const covered = await item.target.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + Math.min(rect.width / 2, 120), rect.y + Math.min(rect.height / 2, 20));
      return !(hit && (el === hit || el.contains(hit)));
    });
    if (covered || box.y < 100) console.log(`  ⚠ 红框可能没框准（被遮挡或不在安全区）：${item.caption}（y=${Math.round(box.y)}, h=${Math.round(box.height)}, 遮挡=${covered}）`);
    boxes.push({ ...box, caption: item.caption });
    console.log(`  框：${item.caption}`);
  }
  await page.evaluate(({ boxes, rounded, inside }) => {
    if (!document.getElementById("demo-style")) {
      const style = document.createElement("style"); style.id = "demo-style";
      style.textContent = "@keyframes demo-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.015)}}";
      document.head.appendChild(style);
    }
    for (const box of boxes) {
      const pad = 8;
      const ring = document.createElement("div"); ring.className = "demo-ring";
      ring.style.cssText = `position:fixed;z-index:99999;pointer-events:none;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.width + pad * 2}px;height:${box.height + pad * 2}px;border:5px solid #e60023;border-radius:${rounded ?? Math.min(box.height / 2 + pad, 40)}px;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px rgba(230,0,35,.7);animation:demo-pulse 1s ease-in-out infinite`;
      const tag = document.createElement("div"); tag.className = "demo-ring";
      const top = inside ? box.y + 10 : box.y > 130 ? box.y - pad - 22 : box.y + box.height + pad - 6;
      tag.style.cssText = `position:fixed;z-index:99999;pointer-events:none;right:${inside ? Math.max(6, window.innerWidth - (box.x + box.width) + 14) : Math.max(6, window.innerWidth - (box.x + box.width) - pad + 6)}px;top:${top}px;max-width:260px;background:#e60023;color:#fff;font:700 14px/1.25 system-ui;padding:4px 9px;border-radius:9px;box-shadow:0 2px 8px rgba(0,0,0,.35)`;
      tag.textContent = box.caption;
      document.body.append(ring, tag);
    }
  }, { boxes, rounded: opts.rounded, inside: opts.inside });
  await sleep(Math.min(ms, 700));
  if (process.env.SHOTS) { shot += 1; await page.screenshot({ path: path.join(OUT, `shot-${String(shot).padStart(2, "0")}.png`) }); }
  await sleep(Math.max(0, ms - 700));
  await page.evaluate(() => document.querySelectorAll(".demo-ring").forEach((node) => node.remove()));
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: "zh-CN", timezoneId: "Asia/Shanghai",
    geolocation: { latitude: 39.983, longitude: 116.307, accuracy: 30 }, permissions: ["geolocation"],
    recordVideo: { dir: OUT, size: { width: 390, height: 844 } },
  });
  const page = await context.newPage();
  const t0 = Date.now();
  const marks: Record<string, number> = {};
  let markIndex = -1;
  const mark = async (name: string) => { marks[name] = (Date.now() - t0) / 1000; if (/Start$/.test(name) || name === "typeStart") { markIndex += 1; await setMarker(page, markIndex); } else await setMarker(page, -1); };
  const main = page.locator("#main-content");
  try {
    // —— 准备：登录、进入发需求页（不进成片）——
    await page.goto(`${BASE}/login`);
    const ownerPhone = `136${String(Date.now()).slice(-8)}`;
    await page.getByLabel("手机号", { exact: true }).fill(ownerPhone);
    await page.getByLabel("验证码", { exact: true }).fill("246810");
    await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
    await page.waitForURL((url) => !/\/login/.test(url.pathname), { timeout: 30_000 });
    await page.goto(`${BASE}/pet-world.html`);
    await page.getByRole("button", { name: "发个需求" }).first().click();
    await page.locator("#chat-input").waitFor();
    await banner(page, 0);
    await sleep(500);

    // —— ① 输入需求 ——
    console.log("▶ ① 输入需求");
    await mark("typeStart");
    await page.locator("#chat-input").click();
    await page.locator("#chat-input").pressSequentially(PROMPT, { delay: 28 });
    await sleep(500);
    await page.getByRole("button", { name: "发送" }).click();
    await mark("sent");

    // —— ② 完善档案：等两张档案出来，用红框同时框住两张卡 ——
    const cards = page.locator("section.scrap-card").filter({ hasText: "宠物档案草稿" });
    await cards.nth(1).waitFor({ timeout: 90_000 });
    await sleep(800);
    console.log("▶ ② 完善档案");
    await banner(page, 1);
    // 缩小到两张卡同时可见
    await main.evaluate((el) => { (el as HTMLElement).style.zoom = "0.55"; });
    await cards.nth(0).evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.evaluate(() => { const m = document.getElementById("main-content"); if (m) m.scrollTop -= 135; });
    await sleep(500);
    await mark("cardsStart");
    await frames(page, [{ target: cards.nth(0), caption: "奶牛：活泼爱玩 · 不要喂零食" }, { target: cards.nth(1), caption: "年糕：怕生慢热 · 肠胃敏感" }], 5200, { rounded: 22, scroll: false, inside: true });
    await mark("cardsEnd");
    await main.evaluate((el) => { (el as HTMLElement).style.zoom = ""; });

    // —— 中间步骤（不进成片）：确认两只猫、定位、建单 ——
    await page.getByRole("button", { name: "确认这只宠物" }).first().click();
    await page.getByText("宠物档案已保存").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
    await sleep(1500);
    await page.getByRole("button", { name: "确认这只宠物" }).first().click();
    await sleep(2000);
    const locate = page.getByRole("button", { name: /使用当前位置/ }).first();
    await locate.scrollIntoViewIfNeeded(); await locate.click(); await sleep(3000);
    const create = page.getByRole("button", { name: "确认需求并建单" });
    await create.scrollIntoViewIfNeeded(); await create.click();
    await page.getByText("一页小小的约定").first().waitFor({ timeout: 120_000 });
    const groups = page.getByTestId("pet-group");
    await groups.first().waitFor({ timeout: 60_000 });
    await sleep(800);

    // —— ③ 个性化方案：计划里对应宠物特性的地方 ——
    console.log("▶ ③ 个性化方案");
    await banner(page, 2);
    await mark("planStart");
    const pick = async (pattern: RegExp, caption: string, ms = 3900) => {
      const node = main.getByText(pattern).first();
      if (await node.count()) await frames(page, [{ target: node, caption }], ms, { rounded: 24 }); else console.log(`  （没找到：${caption}）`);
    };
    // 计划里体现宠物特性的地方：奶牛的喂食任务写明“不要喂零食”；年糕的喂食任务写明“肠胃敏感不换粮”和“怕生保持距离”
    await pick(/主人禁忌：不要喂零食/, "奶牛：喂食任务 · 不要喂零食");
    await pick(/肠胃敏感：不换粮/, "年糕：肠胃敏感不换粮 · 怕生保持距离");
    await mark("planEnd");
    await sleep(600);

    // —— 续接：补资料、选全能宠托师、确认方案（完整录像里有，成片里剪掉），并记下订单号供宠托师视频续接 ——
    console.log("▶ 续接：补资料、选服务方、确认方案");
    const form = page.locator("#owner-details-form");
    await form.scrollIntoViewIfNeeded(); await sleep(600);
    for (const name of ["suppliesLocation", "foodBrand", "emergencyPlan"]) {
      const chip = page.getByTestId(`chips-${name}`).getByRole("button").first();
      if (await chip.count()) { await chip.scrollIntoViewIfNeeded(); await chip.click(); await sleep(500); }
    }
    const terms = form.locator('select[name="cancellationTerms"]');
    if (await terms.count()) { await terms.selectOption({ index: 1 }); await sleep(500); }
    await form.getByRole("button", { name: "保存资料并生成新方案" }).click(); await sleep(6000);
    const sitterCard = page.locator(".sitter-card").filter({ hasText: "山野" }).getByTestId("sitter-select");
    await sitterCard.first().scrollIntoViewIfNeeded(); await sitterCard.first().click(); await sleep(4500);
    const boxes = page.locator("#owner-confirm input[type=checkbox]");
    for (let index = 0; index < await boxes.count(); index += 1) { await boxes.nth(index).scrollIntoViewIfNeeded(); await boxes.nth(index).check().catch(() => undefined); await sleep(400); }
    const confirm = page.getByRole("button", { name: "确认报价与照护方案" });
    await confirm.scrollIntoViewIfNeeded();
    if (!(await confirm.isEnabled())) throw new Error("确认方案按钮仍不可点，订单无法续接");
    await confirm.click(); await sleep(3500);
    const orderId = await page.evaluate(async () => { const response = await fetch("/api/orders"); const body = await response.json(); return (body.data?.orders ?? [])[0]?.id as string | undefined; });
    if (!orderId) throw new Error("没有取到订单号");
    writeFileSync(path.join(OUT, "last-order.json"), JSON.stringify({ orderId, ownerPhone, createdAt: new Date().toISOString() }));
    console.log(`  已确认，订单 ${orderId}（已记到 last-order.json）`);
    await sleep(1500);
  } finally {
    const video = page.video();
    await context.close(); await browser.close();
    const raw = video ? await video.path() : "";
    if (!raw) return;
    const rawTarget = path.join(OUT, "p8-raw.webm");
    renameSync(raw, rawTarget);
    console.log(`原始录像：${rawTarget}`);
    // —— 剪辑：在视频里找品红标记（按出现顺序：typeStart、sent、cardsStart、cardsEnd、planStart、planEnd）——
    const segments = findSegments(rawTarget);
    console.log(`找到 ${segments.length} 个片段：${segments.map((run) => `${run.start.toFixed(1)}-${run.end.toFixed(1)}`).join(" ")}`);
    if (segments.length < 3) { console.log("同步片段不足 3 个，无法剪辑（保留原始录像）"); return; }
    const typing = { s: segments[0].start + 0.05, e: segments[0].end - 0.05, speed: 2.5 };
    const profile = { s: segments[1].start + 0.05, e: segments[1].end - 0.05, speed: 1 };
    const plan = { s: segments[2].start + 0.05, e: segments[2].end - 0.05, speed: 1 };
    const parts = [typing, profile, plan];
    const filter = parts.map((part, index) => `[0:v]trim=start=${part.s.toFixed(2)}:end=${part.e.toFixed(2)},setpts=(PTS-STARTPTS)/${part.speed}[v${index}]`).join(";")
      + `;${parts.map((_, index) => `[v${index}]`).join("")}concat=n=${parts.length}:v=1:a=0,crop=iw-8:ih-8:8:8,scale=540:1168:flags=lanczos,fps=30[out]`;
    const output = path.join(OUT, "p8-demo-20s.mp4");
    const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", rawTarget, "-filter_complex", filter, "-map", "[out]", "-c:v", "libx264", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output], { stdio: "inherit" });
    const seconds = parts.reduce((sum, part) => sum + (part.e - part.s) / part.speed, 0);
    console.log(result.status === 0 ? `成片：${output}（约 ${seconds.toFixed(1)} 秒）` : "ffmpeg 剪辑失败（需要 brew install ffmpeg）");
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
