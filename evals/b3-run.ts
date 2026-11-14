import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { generateCareContract } from "../src/server/ai/care-contract";
import { createLlmAdapter } from "../src/server/ai/llm";
import { redactAgentValue } from "../src/server/agent/coordinator";
import { checkB3Fixture, loadB3Fixture, type B3Check } from "./b3-fixture";
import type { CareContractResult } from "../src/lib/contracts";

async function main() {
  const args = process.argv.slice(2); if (args[0] === "--") args.shift();
  if (args.length && !(args.length === 2 && args[0] === "--output" && args[1])) throw new Error("B3_EVAL_ARGUMENTS_INVALID");
  const fixture = loadB3Fixture();
  const adapter = createLlmAdapter();
  const requestedMode = process.env.AI_MODE === "real" ? "real" : process.env.AI_MODE === "fake" ? "fake" : "auto";
  const output = args.length ? args[1] : `experiments/b3-${requestedMode}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  const target = path.resolve(output);
  if (!target.startsWith(path.resolve("experiments") + path.sep)) throw new Error("B3_EVAL_OUTPUT_OUTSIDE_EXPERIMENTS");
  const secrets = Object.entries(process.env).filter(([key, value]) => /API_KEY|SECRET|PASSWORD|TOKEN|_KEY$/.test(key) && Boolean(value)).map(([, value]) => value!);
  function scrub(value: unknown): unknown {
    if (typeof value === "string") return secrets.reduce((clean, secret) => clean.split(secret).join("[REDACTED]"), value);
    if (Array.isArray(value)) return value.map(scrub);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [String(scrub(key)), scrub(item)]));
    return value;
  }
  const safe = (value: unknown) => scrub(redactAgentValue(value));
  const reports: Array<{ caseId: string; inputKind: string; durationMs: number; checks: B3Check[]; result?: CareContractResult; errorCode?: string }> = [];
  for (const [caseId, input, customer] of [["customer-merchant-case", fixture.customer, true], ["ordinary-cat-control", fixture.ordinary, false]] as const) {
    const started = Date.now();
    try {
      const result = await generateCareContract(input, adapter);
      reports.push({ caseId, inputKind: customer ? "repository-fixture" : "synthetic-ordinary-control", durationMs: Date.now() - started, checks: checkB3Fixture(input, result.draft, fixture, customer), result });
    } catch {
      reports.push({ caseId, inputKind: customer ? "repository-fixture" : "synthetic-ordinary-control", durationMs: Date.now() - started, checks: [{ name: "generation-completed", passed: false }], errorCode: "B3_EVAL_GENERATION_FAILED" });
    }
  }
  const first = reports[0].result?.draft, second = reports[1].result?.draft;
  const different = Boolean(first && second && ["FEED", "OBSERVE"].every((code) => first.tasks.find((task) => task.code === code)?.instruction !== second.tasks.find((task) => task.code === code)?.instruction));
  reports[0].checks.push({ name: "ordinary-and-special-tasks-differ", passed: different });
  const status = (report: typeof reports[number]) => report.checks.every((check) => check.passed) ? "passed" : "failed";
  for (const report of reports) console.log(JSON.stringify(safe({ caseId: report.caseId, status: status(report), mode: report.result?.mode, modelAttempts: report.result?.modelAttempts, fallbackReason: report.result?.fallbackReason, durationMs: report.durationMs, checks: report.checks, errorCode: report.errorCode })));
  const summary = { provider: adapter.provider, model: adapter.model, requestedMode, adapterMode: adapter.mode, total: reports.length, passed: reports.filter((report) => status(report) === "passed").length, failed: reports.filter((report) => status(report) === "failed").length, realResults: reports.filter((report) => report.result?.mode === "real").length, fallbackResults: reports.filter((report) => adapter.mode === "real" && report.result?.mode === "fake").length };
  const artifact = { runAt: new Date().toISOString(), source: fixture.source, harness: "Synthetic order IDs/source are test wrappers only; no real order or persistence was created; price tiers were not evaluated.", summary, cases: reports.map((report) => ({ ...report, status: status(report) })) };
  const sanitized = safe(artifact);
  if (!fixture.privateContentFree(sanitized)) throw new Error("B3_EVAL_PRIVACY_CHECK_FAILED");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(sanitized, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  console.log(JSON.stringify({ type: "artifact", path: path.relative(process.cwd(), target) }));
  console.log(JSON.stringify(safe({ type: "summary", ...summary })));
  if (summary.failed) process.exitCode = 1;
}

main().catch(() => { console.error(JSON.stringify({ code: "B3_EVAL_FAILED" })); process.exitCode = 1; });
