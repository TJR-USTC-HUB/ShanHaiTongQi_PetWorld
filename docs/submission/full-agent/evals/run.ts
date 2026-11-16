import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractionResultSchema } from "../src/lib/contracts/conversation";
import { extractConversation } from "../src/server/ai/conversation-extractor";
import { createLlmAdapter } from "../src/server/ai/llm";
import { redactAgentValue } from "../src/server/agent/coordinator";
import { b2Cases, checkB2Case } from "./b2-cases";

function scrub(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return secrets.reduce((clean, secret) => clean.split(secret).join("[REDACTED]"), value);
  if (Array.isArray(value)) return value.map((item) => scrub(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [String(scrub(key, secrets)), scrub(item, secrets)]));
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  if (args.length && !(args.length === 2 && args[0] === "--output" && args[1])) throw new Error("EVAL_ARGUMENTS_INVALID");
  const adapter = createLlmAdapter();
  const requestedMode = process.env.AI_MODE === "real" ? "real" : process.env.AI_MODE === "fake" ? "fake" : "auto";
  const output = args.length ? args[1] : requestedMode === "real" || adapter.mode === "real" ? `experiments/b2-real-${new Date().toISOString().replace(/[:.]/g, "-")}.json` : undefined;
  const target = output ? path.resolve(output) : undefined;
  if (target && !target.startsWith(path.resolve("experiments") + path.sep)) throw new Error("EVAL_OUTPUT_OUTSIDE_EXPERIMENTS");
  const secrets = Object.entries(process.env).filter(([key, value]) => /API_KEY|SECRET|PASSWORD/.test(key) && Boolean(value)).map(([, value]) => value!);
  const safe = (value: unknown) => scrub(redactAgentValue(value), secrets);
  const reports: Record<string, unknown>[] = [];
  for (const item of b2Cases) {
    const start = Date.now();
    try {
      const result = extractionResultSchema.parse(await extractConversation({ message: item.message, context: item.context, adapter }));
      const checks = checkB2Case(item, result);
      const report = { caseId: item.id, category: item.category, requestedMode, adapterMode: adapter.mode, mode: result.mode, fallbackReason: result.fallbackReason ?? adapter.fallbackReason, status: checks.every((check) => check.passed) ? "passed" : "failed", durationMs: Date.now() - start, checks, result };
      reports.push(report);
      console.log(JSON.stringify(safe(report)));
    } catch {
      const report = { caseId: item.id, category: item.category, requestedMode, adapterMode: adapter.mode, status: "failed", durationMs: Date.now() - start, errorCode: "EVAL_EXTRACTION_FAILED" };
      reports.push(report); console.log(JSON.stringify(report));
    }
  }
  const summary = { type: "summary", provider: adapter.provider, model: adapter.model, requestedMode, adapterMode: adapter.mode, total: reports.length, passed: reports.filter((report) => report.status === "passed").length, failed: reports.filter((report) => report.status !== "passed").length, realResults: reports.filter((report) => report.mode === "real").length, fallbackResults: reports.filter((report) => (requestedMode === "real" || adapter.mode === "real") && report.mode === "fake").length };
  if (target) {
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(safe({ runAt: new Date().toISOString(), summary, cases: reports }), null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    console.log(JSON.stringify({ type: "artifact", path: path.relative(process.cwd(), target) }));
  }
  console.log(JSON.stringify(safe(summary)));
  if (summary.failed) process.exitCode = 1;
}

main().catch(() => {
  console.error(JSON.stringify({ status: "failed", code: "EVAL_RUN_FAILED" }));
  process.exitCode = 1;
});
