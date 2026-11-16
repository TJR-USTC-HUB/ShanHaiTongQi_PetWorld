import { describe, expect, it } from "vitest";
import { b2Cases, checkB2Case } from "../evals/b2-cases";
import { extractConversation } from "@/server/ai/conversation-extractor";
import { createLlmAdapter } from "@/server/ai/llm";
import { extractionResultSchema } from "@/lib/contracts/conversation";

describe("B2 six-category evaluation fixtures", () => {
  it.each(b2Cases)("$id satisfies its explicit assertions in deterministic mode", async (item) => {
    const result = extractionResultSchema.parse(await extractConversation({ message: item.message, context: item.context, adapter: createLlmAdapter({ env: { AI_MODE: "fake" } }) }));
    expect(checkB2Case(item, result).filter((check) => !check.passed)).toEqual([]);
    expect(result.mode).toBe("fake");
  });
});
