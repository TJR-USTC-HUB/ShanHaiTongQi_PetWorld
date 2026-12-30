import { describe, expect, it } from "vitest";
import { collectAcceptanceBlockers, isAcceptanceBlockingIssue } from "@/lib/contracts";
import { getFulfillmentReportDetails } from "@/server/orders/fulfillment";

type ReportDb = NonNullable<Parameters<typeof getFulfillmentReportDetails>[2]>;

function mockDb(parts: {
  accepted?: boolean;
  status?: string;
  tasks?: unknown[];
  orderIssues?: unknown[];
  billing?: unknown[];
}): ReportDb {
  const draft = { id: "draft", version: 2, status: "DRAFT" };
  const signed = { id: "accepted", version: 1, status: "ACCEPTED" };
  const accepted = Boolean(parts.accepted);
  return {
    order: { findUnique: async () => ({ ownerId: "owner", sitterId: null, status: parts.status || "COMPLETED" }) },
    orderEventV13: { findMany: async () => [] },
    reportV13: {
      count: async () => (accepted ? 1 : 0),
      findFirst: async ({ where }: { where: { status?: string } }) =>
        where.status === "ACCEPTED" ? (accepted ? signed : null) : draft,
    },
    taskV13: { findMany: async () => parts.tasks || [] },
    billingEntryV13: { findMany: async () => parts.billing || [] },
    issueV13: { findMany: async () => parts.orderIssues || [] },
  } as unknown as ReportDb;
}

describe("Owner report details", () => {
  it.each([true, false])("keeps tasks and billing separate when accepted = %s", async (accepted) => {
    const tasks = [{ id: "feed", title: "喂食", evidences: [{ id: "photo" }], issues: [] }];
    const billing = [{ id: "fee", platformFeeCents: 300, state: "SIMULATED" }];
    const orderIssues = [{ id: "loc", type: "LOCATION_CONFLICT", status: "OPEN", reason: "定位待确认", taskId: null }];
    const db = mockDb({ accepted, tasks, billing, orderIssues, status: "COMPLETED" });

    await expect(getFulfillmentReportDetails("order", "owner", db)).resolves.toEqual({
      report: accepted ? { id: "accepted", version: 1, status: "ACCEPTED" } : { id: "draft", version: 2, status: "DRAFT" },
      tasks,
      billing,
      orderIssues,
      acceptance: { blocked: false, blockers: [] },
    });
    await expect(getFulfillmentReportDetails("order", "stranger", db)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("surfaces order-level and task-level blockers with the server gate", async () => {
    const tasks = [{
      id: "feed",
      title: "喂食",
      evidences: [],
      issues: [
        { id: "miss", type: "MISSING_EVIDENCE", status: "OPEN", reason: "缺少服务后照片", taskId: "feed" },
        { id: "dup", type: "LOCATION_CONFLICT", status: "OPEN", reason: "定位偏离", taskId: "feed" },
        { id: "done", type: "MISSING_EVIDENCE", status: "RESOLVED", reason: "已补证", taskId: "feed" },
      ],
    }];
    const orderIssues = [
      { id: "safe", type: "PET_SAFETY_CONCERN", status: "HUMAN_REVIEW", reason: "需人工复核", taskId: null },
      { id: "loc", type: "LOCATION_CONFLICT", status: "OPEN", reason: "订单级定位", taskId: null },
    ];
    const db = mockDb({ tasks, orderIssues, status: "COMPLETED" });
    const details = await getFulfillmentReportDetails("order", "owner", db);
    expect(details.acceptance.blocked).toBe(true);
    expect(details.acceptance.blockers.map((item) => item.issueId).sort()).toEqual(["miss", "safe"]);
    expect(details.orderIssues).toHaveLength(2);
    expect(isAcceptanceBlockingIssue(orderIssues[1]!)).toBe(false);
    expect(collectAcceptanceBlockers({ orderIssues, tasks }).map((item) => item.scope).sort()).toEqual(["order", "task"]);
  });
});
