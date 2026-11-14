import { describe, expect, it } from "vitest";
import { activeOrderStatuses, billingStateLabels, fulfillmentStateLabels, issueStatusLabels, locationStateLabels, orderSourceLabels, orderStatusLabels, reportStatusLabels, statusLabel, taskStatusLabels } from "@/lib/status-labels";
import { BILLING_STATES, FULFILLMENT_STATES, ISSUE_STATUSES, LOCATION_STATES, ORDER_SOURCES, ORDER_STATUSES, REPORT_STATUSES, TASK_STATUSES } from "@/lib/status-test-values";

describe("状态中文映射", () => {
  it("每个 V1.3 枚举值都有中文文案", () => {
    for (const value of ORDER_STATUSES) expect(orderStatusLabels[value]).toBeTruthy();
    for (const value of ORDER_SOURCES) expect(orderSourceLabels[value]).toBeTruthy();
    for (const value of TASK_STATUSES) expect(taskStatusLabels[value]).toBeTruthy();
    for (const value of ISSUE_STATUSES) expect(issueStatusLabels[value]).toBeTruthy();
    for (const value of REPORT_STATUSES) expect(reportStatusLabels[value]).toBeTruthy();
    for (const value of FULFILLMENT_STATES) expect(fulfillmentStateLabels[value]).toBeTruthy();
    for (const value of LOCATION_STATES) expect(locationStateLabels[value]).toBeTruthy();
    for (const value of BILLING_STATES) expect(billingStateLabels[value]).toBeTruthy();
    expect(activeOrderStatuses).toContain("PROVIDER_PENDING");
    expect(statusLabel("PROVIDER_PENDING")).toBe("等待宠托师确认");
  });
});
