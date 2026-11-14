import { describe, expect, it, vi } from "vitest";
import { chooseExceptionAction, generateReportSummary, interpretObservation } from "@/server/ai/model-ops";
import type { LlmAdapter, LlmRequest } from "@/server/ai/llm";

const metadata = { mode: "real" as const, provider: "deepseek" as const, model: "synthetic-model", supportsImages: false };
function model(reply: (request: LlmRequest, attempt: number) => string): LlmAdapter & { complete: ReturnType<typeof vi.fn> } {
  let attempt = 0;
  const complete = vi.fn(async (request: LlmRequest) => ({ ...metadata, content: reply(request, ++attempt), toolCalls: [], finishReason: "stop" as const }));
  return { ...metadata, complete, async *stream() { throw new Error("unused"); } };
}

describe("real model business operations", () => {
  it("validates observation output, retries once, and keeps hard-risk rules authoritative", async () => {
    const adapter = model((_request, attempt) => attempt === 1 ? "{broken" : JSON.stringify({ findings: ["文本提到异常"], mentionsRisk: false, mentionsAmountConflict: false }));
    const result = await interpretObservation({ observation: "猫咪呕吐，填报0克", expectedAmountG: 40, adapter });
    expect(adapter.complete).toHaveBeenCalledTimes(2);
    expect(result.mode).toBe("model");
    expect(result.mentionsRisk).toBe(true);
    expect(result.mentionsAmountConflict).toBe(true);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("never lets model exception advice downgrade a high-risk observation", async () => {
    const adapter = model(() => JSON.stringify({ action: "REQUEST_EVIDENCE", instruction: "请补一张照片" }));
    const result = await chooseExceptionAction({ issueType: "PET_SAFETY_CONCERN", reason: "观察文字包含呕吐，需要人工确认", adapter });
    expect(result.mode).toBe("rule");
    expect(result.action).toBe("HUMAN_REVIEW");
    expect(result.fallbackReason).toBe("MODEL_HIGH_RISK_OVERRIDDEN");
  });

  it("does not let a model false positive create a safety conclusion", async () => {
    const adapter = model(() => JSON.stringify({ findings: ["模型猜测存在异常"], mentionsRisk: true, mentionsAmountConflict: true }));
    const result = await interpretObservation({ observation: "吃完了", expectedAmountG: 40, adapter });
    expect(result.mode).toBe("model");
    expect(result.mentionsRisk).toBe(false);
    expect(result.mentionsAmountConflict).toBe(false);
  });

  it("rejects forbidden report language and falls back to a grounded summary", async () => {
    const adapter = model(() => JSON.stringify({ summary: "全部核验通过，可信度99%" }));
    const result = await generateReportSummary({ items: [{ taskId: "task-1", fulfillmentState: "EVIDENCE_SUPPORTED", issueCount: 0 }], adapter });
    expect(result.mode).toBe("rule");
    expect(result.summary).not.toMatch(/全部核验通过|可信度|%/);
    expect(result.summary).toContain("任务");
  });

  it("labels model calls with a feature without placing usage metadata in provider messages", async () => {
    let seen: LlmRequest | undefined;
    const adapter = model((request) => { seen = request; return JSON.stringify({ findings: [], mentionsRisk: false, mentionsAmountConflict: false }); });
    await interpretObservation({ observation: "吃完了", adapter, usage: { orderId: "order-1", userId: "user-1" } });
    expect(seen?.usage?.feature).toBe("fulfillment_observation");
    expect(JSON.stringify(seen?.messages)).not.toContain("order-1");
    expect(JSON.stringify(seen?.messages)).not.toContain("user-1");
  });
});
