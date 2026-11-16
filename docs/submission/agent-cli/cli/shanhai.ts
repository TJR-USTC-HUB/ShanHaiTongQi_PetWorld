import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDemo } from "./demo";
import { loadEnv, modelLabel } from "./model";
import { planningFlow } from "./planning";
import { reviewFlow, reviewInteractive } from "./review";
import { banner, c, choose, closeInput, say } from "./ui";
import { rulesPath } from "./rules";

/**
 * 山海同栖 · 多 Agent 命令行：选择需要的功能。
 *   pnpm agent                          功能菜单
 *   pnpm agent demo                     一键演示（自带样例照片，自动走完两个功能）
 *   pnpm agent plan ["一句话需求"]      规划：提交需求、追问、个性化任务清单
 *   pnpm agent review [--image 路径 --task "任务"]   任务审核：照片 + 要验证的任务，AI 审核，主人通过/不通过
 */
const here = path.dirname(fileURLToPath(import.meta.url));
export const samplesDir = path.join(here, "samples");

async function main() {
  loadEnv();
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name: string) => { const index = rest.indexOf(`--${name}`); return index >= 0 ? rest[index + 1] : undefined; };
  banner("山海同栖 · 多 Agent 命令行", `模型：${modelLabel()}`);
  try {
    if (command === "demo") await runDemo(rest.includes("--fast"));
    else if (command === "plan") await planningFlow(rest.filter((item) => !item.startsWith("--")).join(" ") || undefined);
    else if (command === "review") { const image = flag("image"), task = flag("task"); if (image && task) await reviewFlow({ imagePath: image, task }); else await reviewInteractive(); }
    else {
      for (;;) {
        say(c.bold("\n请选择功能："));
        const picked = await choose("功能", ["规划：提交需求，AI 追问并生成个性化任务清单", "任务审核：提交照片并说明任务，AI 审核，主人通过 / 不通过", "一键演示（自带样例照片，自动走完两个功能）", "退出"]);
        if (picked === 0) await planningFlow(); else if (picked === 1) await reviewInteractive(); else if (picked === 2) await runDemo(false); else break;
      }
    }
    say(c.dim(`\n主人规则库：${rulesPath()}`));
  } finally { closeInput(); }
}
main().catch((error) => { console.error(error); process.exit(1); });
