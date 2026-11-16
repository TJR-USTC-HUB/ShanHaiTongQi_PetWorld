import { describe, expect, it } from "vitest";
import {
  agentEventSchema,
  agentToolCallSchema,
  authorizedAgentContextSchema,
  careContractDraftSchema,
  dialogueCardSchema,
  evidenceMetadataSchema,
  reportDraftSchema,
  toolContracts,
  verificationResultSchema,
} from "@/lib/contracts";

const order = { orderId: "order-1", source: "MERCHANT_OWNED", ownerId: "owner-1", petId: "pet-1", status: "DRAFT" };
const report = { orderId: "order-1", contractVersion: 1, items: [], state: "DRAFT", generatedAt: "2026-11-14T06:00:00Z" };

describe("B1 shared tool contracts", () => {
  it("registers all eleven P0 tools with explicit side-effect flags", () => {
    expect(Object.keys(toolContracts)).toHaveLength(11);
    expect(Object.entries(toolContracts).filter(([, contract]) => !contract.sideEffect).map(([name]) => name)).toEqual(["get_order_context", "list_matching_providers"]);
    expect(agentToolCallSchema.safeParse({ id: "call-1", name: "open_issue", arguments: { orderId: "order-1" } }).success).toBe(true);
    for (const name of ["execute_sql", "fetch_url", "accept_order", "approve_contract", "pay_order"]) {
      expect(agentToolCallSchema.safeParse({ id: "call-1", name, arguments: {} }).success).toBe(false);
    }
  });

  it("does not let a model supply actor identity, SQL, URLs, or status writes", () => {
    const input = { orderId: "order-1", type: "MISSING_EVIDENCE", reason: "需要后图" };
    expect(toolContracts.open_issue.input.safeParse(input).success).toBe(true);
    for (const extra of [{ actorId: "admin" }, { actor_id: "admin" }, { sql: "delete from orders" }, { url: "https://example.invalid" }, { status: "COMPLETED" }]) {
      expect(toolContracts.open_issue.input.safeParse({ ...input, ...extra }).success).toBe(false);
    }
    expect(toolContracts.open_issue.input.safeParse({ ...input, type: "FRAUD_CONFIRMED" }).success).toBe(false);
    expect(toolContracts.recheck_issue.input.safeParse({ orderId: "order-1", issueId: "issue-1", newEvidenceIds: [] }).success).toBe(false);
  });

  it("keeps server events and model contexts separate and rejects private fields", () => {
    expect(agentEventSchema.safeParse({ eventId: "event-1", orderId: "order-1", traceId: "trace-1", actorId: "actor-1", type: "EVIDENCE_SUBMITTED" }).success).toBe(true);
    expect(authorizedAgentContextSchema.safeParse({ order, pets: [{ petId: "pet-1", name: "奶糖", species: "猫", color: "白色" }] }).success).toBe(true);
    for (const field of ["address", "doorCode", "phone", "profile"]) {
      expect(authorizedAgentContextSchema.safeParse({ order: { ...order, [field]: "private" } }).success).toBe(false);
      expect(authorizedAgentContextSchema.safeParse({ order, pets: [{ petId: "pet-1", name: "奶糖", species: "猫", [field]: "private" }] }).success).toBe(false);
    }
    expect(authorizedAgentContextSchema.safeParse({ order: { ...order, status: "PAID" } }).success).toBe(false);
    expect(authorizedAgentContextSchema.safeParse({ order, issues: [{ issueId: "issue-other", orderId: "order-other", type: "MISSING_EVIDENCE", status: "OPEN", reason: "not authorized" }] }).success).toBe(false);
  });

  it("separates evidence source from fulfillment without inventing confidence scores", () => {
    const evidence = { evidenceId: "ev-1", orderId: "order-1", visitId: "visit-1", taskId: "task-1", uploaderId: "sitter-1", role: "BEFORE", sourceState: "CAPTURE_FLOW_BOUND", sha256: "a".repeat(64), receivedAt: "2026-11-14T06:00:00Z" };
    expect(evidenceMetadataSchema.safeParse(evidence).success).toBe(true);
    expect(evidenceMetadataSchema.safeParse({ ...evidence, sourceState: "EVIDENCE_SUPPORTED" }).success).toBe(false);
    const verification = { taskId: "task-1", contractVersion: 1, evidenceIds: ["ev-1"], ruleFindings: ["MISSING_AFTER_IMAGE"], fulfillmentState: "INSUFFICIENT", recommendedAction: "REQUEST_RESUBMISSION" };
    expect(verificationResultSchema.safeParse(verification).success).toBe(true);
    expect(verificationResultSchema.safeParse({ ...verification, confidence: 0.98 }).success).toBe(false);
    expect(verificationResultSchema.safeParse({ ...verification, fulfillmentState: "ABSOLUTELY_REAL" }).success).toBe(false);
  });

  it("only permits draft reports and bounded integer money", () => {
    expect(reportDraftSchema.safeParse(report).success).toBe(true);
    expect(reportDraftSchema.safeParse({ ...report, state: "ACCEPTED" }).success).toBe(false);
    const input = { orderId: "order-1", requestId: "request-1", rawText: "下周帮忙照护", known: { budgetCents: 12345 } };
    expect(toolContracts.parse_request.input.safeParse(input).success).toBe(true);
    expect(toolContracts.parse_request.input.safeParse({ ...input, known: { budgetCents: 12.34 } }).success).toBe(false);
    expect(toolContracts.parse_request.input.safeParse({ ...input, known: { address: "private" } }).success).toBe(false);
  });

  it("caps verification questions across the whole visit", () => {
    const question = { id: "question-1", prompt: "看到了几只猫？", kind: "number" };
    const task = { code: "OBSERVE", title: "观察", instruction: "按档案确认", requiredEvidence: [], verificationQuestions: [question] };
    const draft = { orderId: "order-1", version: 1, schemaVersion: "1.0", contentHash: "b".repeat(64), tasks: [task, task] };
    expect(careContractDraftSchema.safeParse(draft).success).toBe(true);
    expect(careContractDraftSchema.safeParse({ ...draft, tasks: [task, task, task] }).success).toBe(false);
    expect(careContractDraftSchema.safeParse({ ...draft, approvedBy: "model" }).success).toBe(false);
  });

  it("represents one pet per confirmation card and preserves human confirmation", () => {
    const petCard = { id: "card-1", mode: "fake", kind: "PET_PROFILE_CONFIRM", requiresConfirmation: true, data: { name: "奶糖", species: "猫" } };
    const anotherCard = { ...petCard, id: "card-2", data: { name: "团子", species: "猫" } };
    expect([petCard, anotherCard].map((card) => dialogueCardSchema.parse(card))).toHaveLength(2);
    expect(dialogueCardSchema.safeParse({ ...petCard, data: [petCard.data, anotherCard.data] }).success).toBe(false);
    expect(dialogueCardSchema.safeParse({ ...petCard, requiresConfirmation: false }).success).toBe(false);
    expect(dialogueCardSchema.safeParse({ ...petCard, data: { ...petCard.data, phone: "private" } }).success).toBe(false);
  });

  it("validates all six dialogue card kinds", () => {
    const base = { id: "card-1", mode: "fake" };
    const draft = { orderId: "order-1", version: 1, schemaVersion: "1.0", contentHash: "c".repeat(64), tasks: [{ code: "FEED", title: "喂食", instruction: "遵循主人要求", requiredEvidence: ["SINGLE"] }] };
    const cards = [
      { ...base, kind: "PET_PROFILE_CONFIRM", requiresConfirmation: true, data: { name: "奶糖", species: "猫" } },
      { ...base, kind: "REQUEST_CONFIRM", requiresConfirmation: true, data: { requestId: "req-1", known: {}, missingRequired: ["district"], ownerQuestions: ["在哪个区？"], sourceSpans: [] } },
      { ...base, kind: "CONTRACT_CONFIRM", requiresConfirmation: true, data: draft },
      { ...base, kind: "PROVIDER_CANDIDATES", requiresConfirmation: true, data: { orderId: "order-1", candidates: [{ providerId: "provider-1", distanceM: 100, demo: true }] } },
      { ...base, kind: "ORDER_PROGRESS", requiresConfirmation: false, data: { orderId: "order-1", status: "IN_PROGRESS", summary: "已签到" } },
      { ...base, kind: "REPORT", requiresConfirmation: true, data: { reportId: "report-1", report } },
    ];
    expect(cards.map((card) => dialogueCardSchema.parse(card))).toHaveLength(6);
  });
});
