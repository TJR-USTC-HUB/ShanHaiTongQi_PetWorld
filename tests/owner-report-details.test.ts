import { describe, expect, it } from "vitest";
import { getFulfillmentReportDetails } from "@/server/orders/fulfillment";

type ReportDb = NonNullable<Parameters<typeof getFulfillmentReportDetails>[2]>;

describe("Owner report details", () => {
  it.each([true, false])("keeps tasks and billing separate when accepted = %s", async (accepted) => {
    const draft = { id: "draft", version: 2, status: "DRAFT" };
    const signed = { id: "accepted", version: 1, status: "ACCEPTED" };
    const tasks = [{ id: "feed", evidences: [{ id: "photo" }], issues: [] }];
    const billing = [{ id: "fee", platformFeeCents: 300, state: "SIMULATED" }];
    const db = {
      order: { findUnique: async () => ({ ownerId: "owner", status: "COMPLETED" }) },
      orderEventV13: { findMany: async () => [] },
      reportV13: {
        findFirst: async ({ where }: { where: { status?: string } }) =>
          where.status === "ACCEPTED" ? (accepted ? signed : null) : draft,
      },
      taskV13: { findMany: async () => tasks },
      billingEntryV13: { findMany: async () => billing },
    } as unknown as ReportDb;

    await expect(getFulfillmentReportDetails("order", "owner", db)).resolves.toEqual({
      report: accepted ? signed : draft, tasks, billing,
    });
    await expect(getFulfillmentReportDetails("order", "stranger", db)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
