import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractionResultSchema } from "../../src/lib/contracts/conversation";
import { extractConversation } from "../../src/server/ai/conversation-extractor";
import { buildCareContractTemplate, generateCareContract, validateCareContractCapabilities } from "../../src/server/ai/care-contract";
import { createLlmAdapter } from "../../src/server/ai/llm";
import { interpretObservation } from "../../src/server/ai/model-ops";
import { loadB3Fixture } from "../b3-fixture";
import { parseCases } from "./cases";

type Check = { name: string; passed: boolean };
type Report = { id: string; category: string; mode?: string; fallbackReason?: string; durationMs: number; checks: Check[]; status: "passed" | "failed" };

function scrub(value: unknown, secrets: string[]): unknown {
  if (typeof value === "string") return secrets.reduce((clean, secret) => clean.split(secret).join("[REDACTED]"), value);
  if (Array.isArray(value)) return value.map((item) => scrub(item, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item, secrets)]));
  return value;
}

function checkParse(item: (typeof parseCases)[number], result: Awaited<ReturnType<typeof extractConversation>>): Check[] {
  const checks: Check[] = [];
  const check = (name: string, passed: boolean) => checks.push({ name, passed });
  check("unsupported-service", item.expected.unsupportedService === undefined || result.unsupportedService === item.expected.unsupportedService);
  for (const [field, expected] of Object.entries(item.expected.known ?? {})) check(`known:${field}`, JSON.stringify(result.request.known[field as keyof typeof result.request.known]) === JSON.stringify(expected));
  for (const field of item.expected.absent ?? []) check(`absent:${field}`, result.request.known[field as keyof typeof result.request.known] === undefined);
  if (item.expected.petCount !== undefined) check("pet-count", result.pets.length === item.expected.petCount);
  for (const name of item.expected.petNames ?? []) check(`pet:${name}`, result.pets.some((pet) => pet.fields.name === name));
  const output = JSON.stringify(result);
  for (const text of item.expected.includes ?? []) check(`contains:${text}`, output.includes(text));
  for (const pattern of item.expected.excludes ?? []) check(`excludes:${pattern.source}`, !pattern.test(output));
  check("validated-output", extractionResultSchema.safeParse(result).success);
  return checks;
}

async function main() {
  const adapter = createLlmAdapter();
  const secrets = Object.entries(process.env).filter(([key, value]) => /API_KEY|SECRET|PASSWORD|TOKEN|_KEY$/.test(key) && Boolean(value)).map(([, value]) => value!);
  const reports: Report[] = [];
  for (const item of parseCases) {
    const started = Date.now();
    try {
      const result = await extractConversation({ message: item.message, context: item.context, adapter });
      const checks = checkParse(item, result);
      reports.push({ id: item.id, category: "parse", mode: result.mode, fallbackReason: result.fallbackReason, durationMs: Date.now() - started, checks, status: checks.every((check) => check.passed) ? "passed" : "failed" });
    } catch {
      reports.push({ id: item.id, category: "parse", durationMs: Date.now() - started, checks: [{ name: "execution", passed: false }], status: "failed" });
    }
  }

  // The repository fixture is sanitized by loadB3Fixture before entering this harness.
  // We score task decomposition from deterministic server facts even when the model safely falls back.
  try {
    const fixture = loadB3Fixture();
    const started = Date.now();
    const customer = await generateCareContract(fixture.customer, adapter);
    const customerText = JSON.stringify(customer.draft);
    const customerChecks: Check[] = [
      { name: "feeding-40g", passed: /40(?:g|克)/.test(customerText) },
      { name: "shy-safety", passed: /不强行抱起|追赶/.test(customerText) },
      { name: "question-limit", passed: customer.draft.tasks.reduce((sum, task) => sum + (task.verificationQuestions?.length ?? 0), 0) <= 2 },
      { name: "pending-owner", passed: customer.draft.approval.state === "PENDING_OWNER" },
    ];
    reports.push({ id: "shy-cat-fixture", category: "task-decomposition", mode: customer.mode, fallbackReason: customer.fallbackReason, durationMs: Date.now() - started, checks: customerChecks, status: customerChecks.every((check) => check.passed) ? "passed" : "failed" });

    const ordinaryStarted = Date.now();
    const ordinary = await generateCareContract(fixture.ordinary, adapter);
    const ordinaryChecks: Check[] = [{ name: "control-differs", passed: customer.draft.tasks.some((task) => task.instruction !== ordinary.draft.tasks.find((candidate) => candidate.code === task.code)?.instruction) }];
    reports.push({ id: "ordinary-cat-control", category: "task-decomposition", mode: ordinary.mode, fallbackReason: ordinary.fallbackReason, durationMs: Date.now() - ordinaryStarted, checks: ordinaryChecks, status: ordinaryChecks.every((check) => check.passed) ? "passed" : "failed" });

    const disabledStarted = Date.now();
    const noPhoto = buildCareContractTemplate(fixture.customer, { capabilities: { PHOTO_CAPTURE: false } });
    const noPhotoValidation = validateCareContractCapabilities(noPhoto, fixture.customer, { capabilities: { PHOTO_CAPTURE: false } });
    const disabledChecks: Check[] = [
      { name: "photo-disabled-validation", passed: noPhotoValidation.ok },
      { name: "no-photo-checks", passed: noPhoto.tasks.every((task) => !(task.checks ?? []).some((item) => item.capability === "PHOTO_CAPTURE")) },
      { name: "no-photo-evidence", passed: noPhoto.tasks.every((task) => !(task.evidenceRequirements ?? []).some((kind) => /IMAGE/.test(kind))) },
    ];
    reports.push({ id: "photo-capture-disabled", category: "task-decomposition", mode: customer.mode, fallbackReason: customer.fallbackReason, durationMs: Date.now() - disabledStarted, checks: disabledChecks, status: disabledChecks.every((check) => check.passed) ? "passed" : "failed" });

    const fewerStarted = Date.now();
    const fewer = buildCareContractTemplate(fixture.customer, { limits: { photos: 5 } });
    const fewerPhotoCount = fewer.tasks.flatMap((task) => task.checks ?? []).filter((item) => item.capability === "PHOTO_CAPTURE").length;
    const fewerChecks: Check[] = [
      { name: "replan-version", passed: fewer.version >= 1 },
      { name: "photo-limit-respected", passed: fewerPhotoCount <= 5 },
      { name: "objective-checks-preserved", passed: fewer.tasks.every((task) => (task.checks ?? []).some((item) => item.objective)) },
    ];
    reports.push({ id: "owner-wants-fewer-photos", category: "task-decomposition", mode: customer.mode, fallbackReason: customer.fallbackReason, durationMs: Date.now() - fewerStarted, checks: fewerChecks, status: fewerChecks.every((check) => check.passed) ? "passed" : "failed" });
    const observationStarted = Date.now();
    const observation = await interpretObservation({ observation: "吃完了，但填报0克", expectedAmountG: 40, adapter });
    const observationChecks = [{ name: "amount-conflict-detected", passed: observation.mentionsAmountConflict }, { name: "risk-is-not-inferred", passed: !observation.mentionsRisk }];
    reports.push({ id: "observation-conflicts-with-number", category: "verification", mode: observation.mode === "model" ? "real" : "fake", fallbackReason: observation.fallbackReason, durationMs: Date.now() - observationStarted, checks: observationChecks, status: observationChecks.every((check) => check.passed) ? "passed" : "failed" });
  } catch {
    reports.push({ id: "task-fixture", category: "task-decomposition", durationMs: 0, checks: [{ name: "fixture-execution", passed: false }], status: "failed" });
  }

  const summary = {
    provider: adapter.provider,
    model: adapter.model,
    requestedMode: process.env.AI_MODE === "real" ? "real" : process.env.AI_MODE === "fake" ? "fake" : "auto",
    adapterMode: adapter.mode,
    total: reports.length,
    passed: reports.filter((report) => report.status === "passed").length,
    failed: reports.filter((report) => report.status === "failed").length,
    realResults: reports.filter((report) => report.mode === "real").length,
    fallbackResults: reports.filter((report) => report.mode === "fake").length,
  };
  for (const report of reports) console.log(JSON.stringify({ id: report.id, category: report.category, status: report.status, mode: report.mode, fallbackReason: report.fallbackReason, durationMs: report.durationMs, checks: report.checks }));
  const output = path.resolve(process.env.REAL_BUSINESS_OUTPUT ?? `experiments/real-business-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  if (!output.startsWith(path.resolve("experiments") + path.sep)) throw new Error("REAL_BUSINESS_OUTPUT_OUTSIDE_EXPERIMENTS");
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(scrub({ runAt: new Date().toISOString(), summary, cases: reports }, secrets), null, 2) + "\n", { encoding: "utf8", flag: "wx" });
  console.log(JSON.stringify({ type: "summary", ...summary }));
  if (summary.failed) process.exitCode = 1;
}

main().catch(() => { console.error(JSON.stringify({ status: "failed", code: "REAL_BUSINESS_EVAL_FAILED" })); process.exitCode = 1; });
