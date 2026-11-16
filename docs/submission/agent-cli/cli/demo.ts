import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assessRequestSafety, safetyText } from "../src/server/ai/request-safety";
import { textModel } from "./model";
import { planningFlow } from "./planning";
import { reviewFlow } from "./review";
import { banner, c, say, sleep, setScript } from "./ui";

/** 一键演示：自带样例照片和脚本答案，自动走完“规划”和“任务审核”，不需要打字。 */
const samples = path.join(path.dirname(fileURLToPath(import.meta.url)), "samples");
const PROMPT = "帮我喂猫，我有两只小猫，一只叫奶牛的奶牛猫，活泼爱玩，不要喂零食；一只叫年糕的中华田园猫，怕生慢热，肠胃敏感，定时喂食";

export async function runDemo(fast: boolean) {
  const pace = fast ? 0 : 22;
  process.env.SHANHAI_AGENT_HOME = mkdtempSync(path.join(os.tmpdir(), "shanhai-demo-")); // 演示用临时规则库，不影响你自己的
  const pause = () => (fast ? Promise.resolve() : sleep(1200));

  banner("演示 1/3  规划：提交需求 → 追问 → 个性化任务清单", "一句话需求缺时间、时长、预算和区域，AI 会逐项追问");
  setScript([[/请描述这次的需求/, PROMPT], [/几点/, "明天中午12点"], [/多久/, "1 小时"], [/预算/, "80 元"], [/哪个区/, "海淀区"], [/禁忌/, ""], [/注意/, ""]], pace);
  await planningFlow();
  await pause();

  banner("演示 2/3  安全与歧义检查：危险喂法给出危害和原因，歧义先追问", "大模型判断，不是固定词表");
  setScript(undefined);
  for (const message of ["我要喂我的狗巧克力", "我要喂我的小浣熊小浣熊", "我要喂我的老鼠老鼠药"]) {
    say(`\n${c.yellow("› ")}${c.green(message)}`);
    const result = await assessRequestSafety({ message, adapter: textModel() });
    const text = safetyText(result);
    if (text) say(c.yellow(text));
    if (result.clarification) say(c.bold(`${result.clarification.question}  ${c.dim(`[${result.clarification.options.map((option) => option.label).join(" / ")}]`)}`));
    if (!text && !result.clarification) say(c.dim("没有发现问题。"));
  }
  await pause();

  banner("演示 3/3  任务审核：照片 + 任务，AI 默认审核", "主人只有“通过 / 不通过”两个按钮");
  const full = path.join(samples, "food-bowl-only.webp"); // 只有一碗猫粮，没有水碗
  say(c.dim("\n【例 1】照片是一碗猫粮，任务是换水 → AI 应指出图像不符、没有水；主人直接回车 = 采纳 AI"));
  setScript([[/主人选择/, ""]], pace); await reviewFlow({ imagePath: full, task: "给猫换水（喂水）" });
  await pause();
  say(c.dim("\n【例 2】同一张照片，任务改成喂食 → AI 通过；主人认为不行，点“不通过”，撤销 AI 的通过，并写下理由"));
  setScript([[/主人选择/, "2"], [/不通过的理由/, "必须同时拍到水碗，只拍食碗不通过"]], pace); await reviewFlow({ imagePath: full, task: "按约定给猫喂食" });
  await pause();
  say(c.dim("\n【例 3】再审一次同类任务 → 主人上次的理由已加入规则，AI 这次会带上它"));
  setScript([[/主人选择/, ""]], pace); await reviewFlow({ imagePath: full, task: "按约定给猫喂食" });
  setScript(undefined);
  say(c.bold(c.green("\n演示结束。运行 pnpm agent 可以进入功能菜单自己试。")));
}
