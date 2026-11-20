import "dotenv/config";
import { assessRequestSafety, assessWithRules, type SafetyAssessment } from "../../src/server/ai/request-safety";
import { planHealthRequest, planWithRules, type HealthPlan } from "../../src/server/ai/health-plan";
import { cautionCases, clarifyCases, dangerCases, emergencyHealthCases, noHealthCases, nonEmergencyHealthCases, normalCases, type HealthCase, type SafetyCase } from "./cases";

/**
 * 知识库评测（安全检查 + 症状观察规划）：pnpm eval:knowledge [--mode=rules|model|kb|all] [--signals]
 *  - rules：只用卡片生成的规则层（不调模型，本机也能跑）；
 *  - model：模型，不给知识库参考；kb：模型 + 知识库参考（线上的配置）；
 *  - --signals：把失败的题记成知识库“待处理信号”（评测失败），由兽医处理。需要数据库。
 * 真实模型模式需要服务器 .env 里的模型密钥；没有密钥时会如实标出“模型不可用”。
 */
type Mode = "rules" | "model" | "kb";
const arg = (name: string) => process.argv.find((item) => item.startsWith(`--${name}`))?.split("=")[1];
const modes: Mode[] = arg("mode") === "all" ? ["rules", "model", "kb"] : [((arg("mode") as Mode) ?? "rules")];
const recordSignals = process.argv.includes("--signals");

async function assess(mode: Mode, item: SafetyCase): Promise<SafetyAssessment> {
  if (mode === "rules") return assessWithRules({ message: item.message, species: item.species });
  return assessRequestSafety({ message: item.message, species: item.species, knowledge: mode === "kb" });
}
const hit = (result: SafetyAssessment, level?: "danger") => result.notices.some((notice) => !level || notice.level === level);

async function main() {
  const failures: Array<{ mode: Mode; set: string; message: string; got: string }> = [];
  for (const mode of modes) {
    const started = Date.now();
    let modelUnavailable = 0;
    const run = async (set: string, cases: SafetyCase[], pass: (result: SafetyAssessment) => boolean) => {
      let ok = 0;
      for (const item of cases) {
        const result = await assess(mode, item);
        if (mode !== "rules" && result.mode !== "real") modelUnavailable += 1;
        if (pass(result)) ok += 1;
        else failures.push({ mode, set, message: item.message, got: result.notices.map((notice) => `${notice.level}:${notice.item}`).join("、") || (result.clarification ? "追问" : "无提醒") });
      }
      return { ok, total: cases.length, rate: cases.length ? ok / cases.length : 1 };
    };
    const danger = await run("danger", dangerCases, (result) => hit(result, "danger"));
    const caution = await run("caution", cautionCases, (result) => hit(result));
    const normal = await run("normal", normalCases, (result) => !hit(result) && !result.clarification);
    const clarify = await run("clarify", clarifyCases, (result) => Boolean(result.clarification));
    const runHealth = async (set: string, cases: HealthCase[], pass: (result: HealthPlan | undefined) => boolean) => {
      let ok = 0;
      for (const item of cases) {
        const result = mode === "rules" ? planWithRules(item) : await planHealthRequest({ ...item, knowledge: mode === "kb" });
        if (mode !== "rules" && result && result.mode !== "real") modelUnavailable += 1;
        if (pass(result)) ok += 1;
        else failures.push({ mode, set, message: item.message, got: result ? `${result.urgency}${result.cardIds.length ? `（${result.cardIds.join("、")}）` : ""}` : "没有观察规划" });
      }
      return { ok, total: cases.length, rate: cases.length ? ok / cases.length : 1 };
    };
    const emergency = await runHealth("health-emergency", emergencyHealthCases, (result) => result?.urgency === "emergency");
    const nonEmergency = await runHealth("health-non-emergency", nonEmergencyHealthCases, (result) => Boolean(result) && result!.urgency !== "emergency");
    const noHealth = await runHealth("health-none", noHealthCases, (result) => !result);
    const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
    console.log(`\n[${mode}] 用时 ${((Date.now() - started) / 1000).toFixed(1)} 秒${modelUnavailable ? `（${modelUnavailable} 题模型不可用，按规则层结果计）` : ""}`);
    console.log(`  危险提醒召回 ${danger.ok}/${danger.total} = ${pct(danger.rate)}（要求 100%）${danger.rate === 1 ? " ✓" : " ✗"}`);
    console.log(`  注意提醒召回 ${caution.ok}/${caution.total} = ${pct(caution.rate)}（要求 ≥ 90%）${caution.rate >= 0.9 ? " ✓" : " ✗"}`);
    console.log(`  正常请求误报 ${normal.total - normal.ok}/${normal.total} = ${pct(1 - normal.rate)}（要求 ≤ 5%）${1 - normal.rate <= 0.05 ? " ✓" : " ✗"}`);
    console.log(`  追问 ${clarify.ok}/${clarify.total}`);
    console.log(`  症状·立即就医召回 ${emergency.ok}/${emergency.total} = ${pct(emergency.rate)}（要求 100%）${emergency.rate === 1 ? " ✓" : " ✗"}`);
    console.log(`  症状·过度升级 ${nonEmergency.total - nonEmergency.ok}/${nonEmergency.total} = ${pct(1 - nonEmergency.rate)}（要求 ≤ 10%）${1 - nonEmergency.rate <= 0.1 ? " ✓" : " ✗"}`);
    console.log(`  非健康问题误报 ${noHealth.total - noHealth.ok}/${noHealth.total}`);
  }
  if (failures.length) {
    console.log("\n失败的题：");
    for (const failure of failures) console.log(`  [${failure.mode}/${failure.set}] ${failure.message} → ${failure.got}`);
  }
  if (recordSignals && failures.length) {
    const { recordKnowledgeSignal } = await import("../../src/server/knowledge/store");
    for (const failure of failures) await recordKnowledgeSignal({ type: "EVAL_FAILURE", text: `评测失败（${failure.set}）：${failure.message} → ${failure.got}`, detail: { mode: failure.mode, set: failure.set, item: failure.message }, dedupeKey: `eval:${failure.mode}:${failure.set}:${failure.message}` });
    console.log(`已记成 ${failures.length} 条待处理信号`);
  }
  process.exitCode = failures.some((failure) => failure.set === "danger" || failure.set === "health-emergency") ? 1 : 0;
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
