import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";

/** 终端界面小工具：颜色、提问、选择；演示模式下用脚本里的答案“自动输入”。 */
const tty = Boolean(stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code: string) => (text: string) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
export const c = { bold: paint("1"), dim: paint("2"), red: paint("31"), green: paint("32"), yellow: paint("33"), blue: paint("34"), cyan: paint("36") };
export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let rl: readline.Interface | undefined;
export type Scripted = string | [RegExp, string];
let script: Scripted[] | undefined;
let paceMs = 0;
/** 演示用：按顺序给出答案；元素是 [问题匹配, 答案] 时，哪个问题匹配就用哪个答案（问题顺序变了也不会错位）。 */
export function setScript(answers: Scripted[] | undefined, pace = 0) { script = answers ? [...answers] : undefined; paceMs = pace; }
export function closeInput() { rl?.close(); rl = undefined; }

export const say = (text = "") => console.log(text);
export const rule = (title = "") => say(c.dim(`${"─".repeat(4)} ${title} ${"─".repeat(Math.max(2, 52 - title.length * 2))}`));
export function banner(title: string, sub?: string) {
  say(""); say(c.bold(c.cyan(`╭${"─".repeat(54)}╮`)));
  say(c.bold(c.cyan("│ ")) + c.bold(title.padEnd(50 - [...title].filter((ch) => ch.charCodeAt(0) > 255).length)) + c.bold(c.cyan(" │")));
  if (sub) say(c.cyan("│ ") + c.dim(sub.padEnd(50 - [...sub].filter((ch) => ch.charCodeAt(0) > 255).length)) + c.cyan(" │"));
  say(c.bold(c.cyan(`╰${"─".repeat(54)}╯`)));
}

/** 提问：脚本里还有答案就自动“输入”（逐字显示，演示用）；否则等用户在终端输入。 */
export async function ask(question: string, fallback = ""): Promise<string> {
  if (script) {
    const hit = script.findIndex((item) => typeof item === "string" || item[0].test(question));
    const picked = hit >= 0 ? script.splice(hit, 1)[0] : undefined;
    const answer = picked === undefined ? fallback : typeof picked === "string" ? picked : picked[1];
    stdout.write(`${c.yellow("› ")}${question} `);
    for (const ch of answer) { stdout.write(c.green(ch)); if (paceMs) await sleep(paceMs); }
    stdout.write("\n"); if (paceMs) await sleep(paceMs * 12);
    return answer;
  }
  rl ??= readline.createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question(`${c.yellow("› ")}${question} `)).trim();
  return answer || fallback;
}

/** 数字选择；回车返回 defaultIndex（没有默认值就必须选）。 */
export async function choose(question: string, options: string[], defaultIndex?: number): Promise<number> {
  options.forEach((option, index) => say(`  ${c.bold(String(index + 1))}. ${option}${defaultIndex === index ? c.dim("  （回车）") : ""}`));
  for (;;) {
    const raw = await ask(question);
    if (!raw && defaultIndex !== undefined) return defaultIndex;
    const number = Number(raw);
    if (Number.isInteger(number) && number >= 1 && number <= options.length) return number - 1;
    say(c.red("  请输入选项前的数字。"));
  }
}
