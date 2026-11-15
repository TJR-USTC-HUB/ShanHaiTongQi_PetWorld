import { spawnSync } from "node:child_process";

/**
 * 只检查这次改了什么（日常开发用，几十秒到几分钟反馈）：
 *   pnpm check:changed                 对比 origin/main 的改动：类型检查 + 改动文件 lint + 受影响的单测 + 改动/新增的 e2e 用例
 *   pnpm check:changed --e2e=name,...  再加指定的 e2e 用例（文件名里包含 name 即可）
 *   pnpm check:changed --base=HEAD~1   换对比基线
 * 全量（lint + typecheck + 全部单测 + 全部 e2e）只在合入 main 前、或改了公共契约/数据库时跑一次：pnpm verify:full
 */
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const base = arg("base") ?? "origin/main";
const git = (args: string[]) => spawnSync("git", args, { encoding: "utf8" }).stdout.split("\n").map((line) => line.trim()).filter(Boolean);
const changed = [...new Set([...git(["diff", "--name-only", "--diff-filter=ACMR", base]), ...git(["ls-files", "--others", "--exclude-standard"])])];
const code = changed.filter((file) => /\.(ts|tsx|js|mjs|prisma|sql|json)$/.test(file) && !file.startsWith("experiments/"));
const lintable = changed.filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && !file.startsWith("public/pet-world") && !file.startsWith("experiments/"));
const run = (title: string, command: string, args: string[]) => {
  console.log(`\n▶ ${title}`);
  const started = Date.now();
  const result = spawnSync(command, args, { stdio: "inherit" });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.status !== 0) { console.error(`✗ ${title}（${seconds}s）失败`); process.exit(result.status ?? 1); }
  console.log(`✓ ${title}（${seconds}s）`);
};

console.log(`对比 ${base}：改动 ${changed.length} 个文件`);
if (!code.length && !arg("e2e")) { console.log("只有文档/截图改动，无需运行测试。"); process.exit(0); }
run("类型检查", "pnpm", ["typecheck"]);
if (lintable.length) run(`lint（${lintable.length} 个改动文件）`, "pnpm", ["exec", "eslint", ...lintable]);
if (code.length) run("受改动影响的单测", "pnpm", ["test", "--changed", base, "--passWithNoTests"]);
const specs = new Set(changed.filter((file) => /^e2e\/.+\.spec\.ts$/.test(file)));
for (const name of (arg("e2e") ?? "").split(",").filter(Boolean)) {
  const found = git(["ls-files", "e2e"]).filter((file) => file.endsWith(".spec.ts") && file.includes(name));
  if (!found.length) console.warn(`没有找到包含「${name}」的 e2e 用例`);
  found.forEach((file) => specs.add(file));
}
if (specs.size) run(`e2e（${specs.size} 个用例文件）`, "pnpm", ["e2e", ...specs]);
else console.log("\n没有改动的 e2e 用例；如改动了界面或接口，请用 --e2e=关键字 指定相关用例。");
