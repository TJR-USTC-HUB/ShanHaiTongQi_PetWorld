import { chromium, type Locator, type Page } from "@playwright/test";
import { mkdirSync, renameSync } from "node:fs";
import path from "node:path";

/**
 * 录制 P8 演示视频：从提交优化后的提示词，到定位、确认订单方案；
 * 重点用红圈圈出“针对两只猫的不同规划”（核心优势）。
 *   pnpm exec tsx scripts/demo-video-p8.ts [--base=http://127.0.0.1:3000] [--out=experiments/p8-demo]
 * 视频是 Playwright 录制的 .webm（浏览器、VLC 可播；QuickTime 不能直接播）。
 */
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const BASE = arg("base") ?? "http://127.0.0.1:3000";
const OUT = path.resolve(arg("out") ?? "experiments/p8-demo");
mkdirSync(OUT, { recursive: true });

// 演示提示词：两只猫各写各的特征，规划才会不一样（奶牛活泼爱玩、不要喂零食；年糕怕生慢热、肠胃敏感）
const PROMPT = "帮我喂猫，我有两只小猫一只叫奶牛的奶牛猫，活泼爱玩，不要喂零食，一只叫年糕的中华田园猫性格 怕生、慢热 饮食 定时喂食、多喝水 偏好 熟悉环境后更放松 注意 肠胃敏感，明天中午12点喂食，服务1小时，预算80元";

let shot = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 页面顶部的步骤说明条 */
async function banner(page: Page, text: string) {
  await page.evaluate((message) => {
    let el = document.getElementById("demo-banner");
    if (!el) {
      el = document.createElement("div"); el.id = "demo-banner";
      el.style.cssText = "position:fixed;left:8px;right:8px;top:8px;z-index:99998;background:rgba(40,28,20,.9);color:#fff;font:600 15px/1.35 system-ui;padding:8px 12px;border-radius:12px;text-align:center;pointer-events:none";
      document.body.appendChild(el);
    }
    el.textContent = message;
  }, text);
}

/** 在元素外画红色椭圆圈，旁边加红色说明；留 ms 毫秒后擦掉 */
async function circle(page: Page, target: Locator, caption: string, ms = 3200, below = true) {
  // 滚到屏幕“安全区”中间（顶部说明条 ~110px、底部输入条/导航 ~690px 以下会遮挡）：最多调 3 次，再验证没被别的元素盖住
  let box = null as Awaited<ReturnType<Locator["boundingBox"]>>;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await sleep(350);
    box = await target.boundingBox();
    if (!box) break;
    const middle = box.y + Math.min(box.height, 400) / 2;
    if (Math.abs(middle - 400) > 6) { await page.evaluate((delta) => { const main = document.getElementById("main-content"); if (main) main.scrollTop += delta; }, middle - 400); await sleep(350); box = await target.boundingBox(); }
    if (box && box.y >= 110 && box.y + Math.min(box.height, 400) <= 690) break;
  }
  if (!box) { console.log(`  （没找到要圈的元素：${caption}）`); return; }
  const covered = await target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + Math.min(rect.width / 2, 120), rect.y + Math.min(rect.height / 2, 20));
    return !(hit && (el === hit || el.contains(hit)));
  });
  if (covered || box.y < 110 || box.y + Math.min(box.height, 400) > 690) console.log(`  ⚠ 红圈可能没框准（被遮挡或不在安全区）：${caption}（y=${Math.round(box.y)}, h=${Math.round(box.height)}, 遮挡=${covered}）`);
  console.log(`  圈：${caption}`);
  await page.evaluate(({ box, caption, below }) => {
    const pad = 10;
    const ring = document.createElement("div");
    ring.className = "demo-ring";
    ring.style.cssText = `position:fixed;z-index:99999;pointer-events:none;left:${box.x - pad}px;top:${box.y - pad}px;width:${box.width + pad * 2}px;height:${box.height + pad * 2}px;border:5px solid #e60023;border-radius:${Math.min(box.height / 2 + pad, 40)}px;box-shadow:0 0 0 3px rgba(255,255,255,.85),0 0 18px rgba(230,0,35,.7);animation:demo-pulse 1s ease-in-out infinite`;
    const tag = document.createElement("div");
    tag.className = "demo-ring";
    // 说明条靠右、压在红圈上边框上：左边是被圈的文字，右边通常是空白，不遮住要看的内容
    const top = box.y > 130 ? box.y - pad - 22 : box.y + box.height + pad - 6;
    tag.style.cssText = `position:fixed;z-index:99999;pointer-events:none;right:${Math.max(6, window.innerWidth - (box.x + box.width) - pad + 6)}px;top:${top}px;max-width:260px;background:#e60023;color:#fff;font:700 14px/1.25 system-ui;padding:4px 9px;border-radius:9px;box-shadow:0 2px 8px rgba(0,0,0,.35)`;
    tag.textContent = caption;
    if (!document.getElementById("demo-style")) {
      const style = document.createElement("style"); style.id = "demo-style";
      style.textContent = "@keyframes demo-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.04)}}";
      document.head.appendChild(style);
    }
    document.body.append(ring, tag);
  }, { box, caption, below });
  await sleep(Math.min(ms, 900));
  if (process.env.SHOTS) { shot += 1; await page.screenshot({ path: path.join(OUT, `shot-${String(shot).padStart(2, "0")}.png`) }); }
  await sleep(Math.max(0, ms - 900));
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
  const step = async (name: string, fn: () => Promise<void>) => { const at = Date.now(); console.log(`▶ ${name}`); await fn(); console.log(`✓ ${name}（${((Date.now() - at) / 1000).toFixed(1)}s）`); };
  try {
    await step("登录", async () => {
      await page.goto(`${BASE}/login`);
      await page.getByLabel("手机号", { exact: true }).fill(`136${String(Date.now()).slice(-8)}`);
      await page.getByLabel("验证码", { exact: true }).fill("246810");
      await page.getByRole("button", { name: "进入山海同栖", exact: true }).click();
      await page.waitForURL((url) => !/\/login/.test(url.pathname), { timeout: 30_000 });
      await page.goto(`${BASE}/pet-world.html`);
      await page.waitForSelector("text=发个需求", { timeout: 30_000 });
      await banner(page, "山海同栖 · 一句话发布，AI 分别规划两只猫");
      await sleep(1500);
    });

    await step("提交优化后的提示词", async () => {
      await page.getByRole("button", { name: "发个需求" }).first().click();
      await banner(page, "① 一句话：两只猫的名字、性格、饮食、时间、预算");
      await page.locator("#chat-input").click();
      await page.locator("#chat-input").pressSequentially(PROMPT, { delay: 28 });
      await sleep(600);
      await page.getByRole("button", { name: "发送" }).click();
    });

    const cards = page.locator("section.scrap-card").filter({ hasText: "宠物档案草稿" });
    await step("两张宠物档案：名字与特征被分别识别", async () => {
      await cards.nth(1).waitFor({ timeout: 90_000 });
      await sleep(1000);
      await banner(page, "② AI 分别识别：两只猫的性格、饮食、禁忌各不相同");
      await circle(page, cards.nth(0).getByText(/活泼爱玩/).first(), "奶牛：活泼爱玩", 2600);
      await circle(page, cards.nth(0).getByText(/不要喂零食/).first(), "奶牛：不要喂零食", 2600);
      await circle(page, cards.nth(1).getByText("怕生、慢热").first(), "年糕：怕生、慢热", 2600);
      await circle(page, cards.nth(1).getByText(/定时喂食/).first(), "年糕：定时喂食、多喝水", 2600);
      await circle(page, cards.nth(1).getByText(/肠胃敏感/).first(), "年糕：肠胃敏感", 2600);
    });

    await step("确认两只宠物", async () => {
      await banner(page, "③ 分别确认两只猫的档案");
      await page.getByRole("button", { name: "确认这只宠物" }).first().click();
      await page.getByText("宠物档案已保存").first().waitFor({ timeout: 30_000 }).catch(() => undefined);
      await sleep(1800);
      await page.getByRole("button", { name: "确认这只宠物" }).first().click();
      await sleep(2200);
    });

    const answerFollowUps = async () => {
      for (let round = 0; round < 6; round += 1) {
        const duration = page.getByRole("button", { name: /^1小时$/ });
        const budget = page.getByRole("button", { name: /^80元$/ });
        if (await duration.count()) { await duration.first().scrollIntoViewIfNeeded(); await circle(page, duration.first(), "点选：服务 1 小时", 1300); await duration.first().click(); await sleep(2500); continue; }
        if (await budget.count()) { await budget.first().scrollIntoViewIfNeeded(); await circle(page, budget.first(), "点选：预算 80 元", 1300); await budget.first().click(); await sleep(2500); continue; }
        break;
      }
    };
    await step("定位：选择服务地点", async () => {
      await answerFollowUps();
      await banner(page, "④ 唯一的追问：服务地点（定位只到区，不进模型）");
      const locate = page.getByRole("button", { name: /使用当前位置/ }).first();
      await locate.scrollIntoViewIfNeeded();
      await circle(page, locate, "点这里使用当前位置", 1800);
      await locate.click();
      await sleep(3500);
    });

    await step("确认需求并建单", async () => {
      await answerFollowUps();
      const create = page.getByRole("button", { name: "确认需求并建单" });
      await create.scrollIntoViewIfNeeded();
      await banner(page, "⑤ 确认需求：照护对象 奶牛、年糕（一份规划）");
      await circle(page, page.getByText(/照护对象：/).first(), "两只猫，一次发布、一份规划", 2600, true);
      await create.click();
      await banner(page, "AI 正在为两只猫分别规划任务……");
      await page.getByText("一页小小的约定").first().waitFor({ timeout: 120_000 });
      await sleep(1200);
    });

    await step("规划：两只猫的差异（核心优势）", async () => {
      await banner(page, "⑥ 针对两只猫的不同规划（核心优势）");
      const groups = page.getByTestId("pet-group");
      await groups.first().waitFor({ timeout: 60_000 });
      const count = await groups.count();
      for (let index = 0; index < count; index += 1) {
        const group = groups.nth(index);
        await circle(page, group, index === 0 ? "第 1 只 · 奶牛" : "第 2 只 · 年糕", 2400);
      }
      const main = page.locator("#main-content");
      const pick = async (pattern: RegExp, caption: string, ms = 3400) => { const node = main.getByText(pattern).first(); if (await node.count()) await circle(page, node, caption, ms); else console.log(`  （没找到：${caption}）`); };
      // 奶牛：活泼、不要喂零食；年糕：怕生保持距离、肠胃敏感、定时喂食多喝水
      await pick(/不要喂零食/, "奶牛：禁忌 不要喂零食（喂食任务里体现）");
      await pick(/怕生，保持距离/, "年糕怕生：保持距离、不强行接触");
      await pick(/投喂时保持距离/, "年糕喂食：放好食物后退开观察");
      await pick(/肠胃敏感/, "年糕肠胃敏感");
      await pick(/定时喂食/, "年糕：定时喂食、多喝水");
    });

    await step("补资料并确认方案", async () => {
      await banner(page, "⑦ 补齐资料、选服务方，确认方案");
      const form = page.locator("#owner-details-form");
      await form.scrollIntoViewIfNeeded(); await sleep(800);
      for (const name of ["suppliesLocation", "foodBrand", "emergencyPlan"]) {
        const chip = page.getByTestId(`chips-${name}`).getByRole("button").first();
        if (await chip.count()) { await chip.scrollIntoViewIfNeeded(); await chip.click(); await sleep(700); }
      }
      const terms = form.locator('select[name="cancellationTerms"]');
      if (await terms.count()) { await terms.selectOption({ index: 1 }); await sleep(600); }
      const save = form.getByRole("button", { name: "保存资料并生成新方案" });
      await save.scrollIntoViewIfNeeded();
      await circle(page, save, "保存后重新生成方案", 1500);
      await save.click(); await sleep(6000);
      await banner(page, "选择服务方：全能宠托师（专科与全能均可接）");
      const sitters = page.locator(".sitter-card").filter({ hasText: "山野" }).getByTestId("sitter-select");
      if (await sitters.count()) { await sitters.first().scrollIntoViewIfNeeded(); await circle(page, sitters.first(), "选择服务方", 1500); await sitters.first().click(); await sleep(4500); }
      const boxes = page.locator("#owner-confirm input[type=checkbox]");
      for (let index = 0; index < await boxes.count(); index += 1) { await boxes.nth(index).scrollIntoViewIfNeeded(); await boxes.nth(index).check().catch(() => undefined); await sleep(600); }
      const confirm = page.getByRole("button", { name: "确认报价与照护方案" });
      await confirm.scrollIntoViewIfNeeded();
      await circle(page, confirm, "确认报价与照护方案", 1800);
      if (await confirm.isEnabled()) { await confirm.click(); await sleep(3500); } else console.log("  ⚠ 确认按钮仍不可点");
      await banner(page, "✅ 方案已确认，等待宠托师接单");
      await sleep(2500);
    });
  } finally {
    const video = page.video();
    await context.close(); await browser.close();
    const file = video ? await video.path() : "";
    if (file) { const target = path.join(OUT, "p8-demo.webm"); renameSync(file, target); console.log(`视频：${target}`); }
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
