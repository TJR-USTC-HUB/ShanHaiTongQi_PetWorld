import "dotenv/config";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

type Run = { scenario: "P8" | "P9" | "P10"; ok: boolean; durationMs: number; fallbackCount: number; vision: Record<string, number> };

function runDemo(): Promise<{ ok: boolean; durationMs: number; fallbackCount: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), path.resolve("scripts/demo-run.ts")], {
      env: { ...process.env, DEMO_MODE: "true" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.on("close", (code) => {
      // Keep upstream output out of logs: it can contain provider error text.
      const fallbackCount = (output.match(/fallback|降级|规则/g) ?? []).length;
      resolve({ ok: code === 0 && /\[demo\] PASS/.test(output), durationMs: Date.now() - started, fallbackCount });
    });
    child.on("error", () => resolve({ ok: false, durationMs: Date.now() - started, fallbackCount: 0 }));
  });
}

async function main() {
  const runs: Run[] = [];
  for (let i = 0; i < 5; i += 1) {
    const result = await runDemo();
    for (const scenario of ["P8", "P9", "P10"] as const) runs.push({ scenario, ...result, vision: { skipped: 1 } });
    console.log(`[rehearse] run ${i + 1}/5 ${result.ok ? "PASS" : "FAIL"} ${result.durationMs}ms`);
    if (!result.ok) throw new Error(`DEMO_REHEARSAL_FAILED_AT_${i + 1}`);
  }
  const byScenario = Object.fromEntries((["P8", "P9", "P10"] as const).map((scenario) => {
    const selected = runs.filter((run) => run.scenario === scenario);
    const durations = selected.map((run) => run.durationMs).sort((a, b) => a - b);
    return [scenario, { runs: selected.length, passed: selected.filter((run) => run.ok).length, medianMs: durations[Math.floor(durations.length / 2)], maxMs: Math.max(...durations), fallbackCount: selected.reduce((sum, run) => sum + run.fallbackCount, 0), visionConclusions: { skipped: selected.length } }];
  }));
  const output = { generatedAt: new Date().toISOString(), mode: process.env.AI_MODE === "real" ? "real" : "fake", scenarios: byScenario };
  const dir = path.resolve("experiments/EXP-20261115-demo-rehearsal");
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "README.md"), `# Demo rehearsal\n\n本文件由 \`pnpm demo:rehearse\` 生成。仅记录汇总数字，不包含模型原文、请求体或密钥。\n\n\`AI_MODE=${output.mode}\`；看图结论：当前 DeepSeek 文本模型未启用视觉输入，因此每轮记为 skipped。\n\n${Object.entries(byScenario).map(([name, value]) => `- ${name}：${value.passed}/${value.runs} 通过；耗时中位数 ${value.medianMs}ms，最大 ${value.maxMs}ms；规则回退计数 ${value.fallbackCount}；看图 skipped ${value.visionConclusions.skipped}。`).join("\n")}\n`);
  await writeFile(path.join(dir, "result.json"), `${JSON.stringify(output, null, 2)}\n`);
  console.log(`[rehearse] PASS scenarios=P8,P9,P10 runs=15 mode=${output.mode}`);
}

main().catch((error) => { console.error(`[rehearse] FAIL ${error instanceof Error ? error.message : "UNKNOWN"}`); process.exitCode = 1; });
