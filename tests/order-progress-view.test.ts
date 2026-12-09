import { describe, expect, it } from "vitest";
import { buildOrderProgress, type OrderProgressInput, type ProgressNode } from "@/server/orders/progress";

function flatten(nodes: ProgressNode[]): ProgressNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

function confirmedBase(): OrderProgressInput {
  return {
    id: "order_1",
    status: "IN_PROGRESS",
    ownerConfirmedAt: "2026-01-01T00:00:00.000Z",
    providerConfirmedAt: "2026-01-01T01:00:00.000Z",
    providerId: "provider_1",
    priceCents: 12000,
    paidPaymentId: null,
    payment: null,
  };
}

describe("buildOrderProgress", () => {
  it("keeps a withdrawn photo trace without presenting its historical pass as the current result", () => {
    const order = confirmedBase();
    order.visitsV13 = [{ id: "v-withdrawn", tasks: [{ id: "t-withdrawn", title: "喂食", status: "PENDING", fulfillmentState: "SELF_REPORTED", evidences: [], withdrawnEvidences: [{ id: "old-photo", withdrawnAt: "2026-01-01T03:00:00Z", withdrawalReason: "拍错碗" }], verifications: [{ id: "old-pass", version: 1, fulfillmentState: "EVIDENCE_SUPPORTED" }, { id: "withdraw-gap", version: 2, fulfillmentState: "INSUFFICIENT", reason: "材料已撤回，请重新上传并提交任务记录" }] }] }];
    const nodes = flatten(buildOrderProgress(order).nodes);
    expect(nodes.find(node => node.id === "task:t-withdrawn")?.state).toBe("attention");
    expect(nodes.find(node => node.id === "evidence:old-photo")?.summary).toContain("不再参与后续核验");
    expect(nodes.find(node => node.id === "evidence:old-photo")?.summary).toContain("拍错碗");
  });

  it("does not treat an untouched pending task's default state as an observed failure", () => {
    const order = confirmedBase();
    order.visitsV13 = [{ id: "v-pending", tasks: [{ id: "t-pending", status: "PENDING", fulfillmentState: "INSUFFICIENT", title: "观察", evidences: [], verifications: [], issues: [] }] }];
    const result = buildOrderProgress(order);
    const node = flatten(result.nodes).find(item => item.id === "task:t-pending");
    expect(node?.state).toBe("pending");
    expect(node?.summary).toContain("等待服务方提交");
    expect(result.nextAction ?? "").not.toContain("补充材料");
  });

  it("treats INSUFFICIENT as attention with the real failure reason and never claims success", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_1", title: "喂食", sequenceNo: 1, status: "SUBMITTED", submittedAt: "2026-01-02T00:10:00.000Z",
          evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
          verifications: [{
            id: "vf_1", version: 1, fulfillmentState: "INSUFFICIENT",
            reason: "缺少食物已补充的照片", recommendedAction: "补拍食盆",
            createdAt: "2026-01-02T00:20:00.000Z",
          }],
          issues: [],
        }],
      }],
    };
    const progress = buildOrderProgress(order);
    const nodes = flatten(progress.nodes);
    const task = nodes.find((node) => node.id === "task:task_1");
    expect(task?.state).toBe("attention");
    expect(task?.summary).toContain("缺少食物已补充的照片");
    const verification = nodes.find((node) => node.id === "verification:vf_1");
    expect(verification?.state).toBe("attention");
    expect(verification?.summary).toContain("缺少食物已补充的照片");
    expect(verification?.summary).toContain("补拍食盆");
    expect(progress.nextAction).toBe("补充材料后重新提交");
  });

  it("never treats SELF_REPORTED as an AI pass", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_1", title: "喂食", status: "SUBMITTED", submittedAt: "2026-01-02T00:10:00.000Z",
          evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
          verifications: [{ id: "vf_1", version: 1, fulfillmentState: "SELF_REPORTED", createdAt: "2026-01-02T00:20:00.000Z" }],
          issues: [],
        }],
      }],
    };
    const task = flatten(buildOrderProgress(order).nodes).find((node) => node.id === "task:task_1");
    expect(task?.state).toBe("active");
    expect(task?.state).not.toBe("done");
  });

  it("passes only EVIDENCE_SUPPORTED and HUMAN_CONFIRMED, labels human confirm as owner", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [
          {
            id: "task_1", title: "铲屎", sequenceNo: 1,
            evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:05:00.000Z" }],
            verifications: [
              { id: "vf_1", version: 1, fulfillmentState: "INSUFFICIENT", reason: "太暗", createdAt: "2026-01-02T00:20:00.000Z" },
              { id: "vf_2", version: 2, fulfillmentState: "EVIDENCE_SUPPORTED", createdAt: "2026-01-02T00:40:00.000Z" },
            ],
            issues: [{ id: "is_1", status: "RESOLVED", taskId: "task_1", resubmissionCount: 1, createdAt: "2026-01-02T00:25:00.000Z" }],
          },
          {
            id: "task_2", title: "换水", sequenceNo: 2,
            verifications: [{ id: "vf_3", version: 1, fulfillmentState: "HUMAN_CONFIRMED", createdAt: "2026-01-02T00:45:00.000Z" }],
            issues: [],
          },
        ],
      }],
    };
    const nodes = flatten(buildOrderProgress(order).nodes);
    const task1 = nodes.find((node) => node.id === "task:task_1");
    expect(task1?.state).toBe("done");
    // Rework history preserved in chronological order.
    expect(task1?.children.map((child) => child.id)).toEqual([
      "evidence:ev_1", "verification:vf_1", "issue:is_1", "verification:vf_2",
    ]);
    const humanNode = nodes.find((node) => node.id === "verification:vf_3");
    expect(humanNode?.actorLabel).toBe("主人");
    const confirmChild = nodes.find((node) => node.id === "task:task_2")?.children.find((c) => c.id === "verification:vf_3");
    expect(confirmChild?.summary).toContain("主人确认通过");
  });

  it("surfaces HUMAN_REVIEW as attention needing a human, not an AI pass", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_1", title: "喂食",
          evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
          verifications: [{
            id: "vf_1", version: 1, fulfillmentState: "HUMAN_REVIEW",
            reason: "照片疑似重复", recommendedAction: "人工核对", createdAt: "2026-01-02T00:20:00.000Z",
          }],
          issues: [],
        }],
      }],
    };
    const progress = buildOrderProgress(order);
    const task = flatten(progress.nodes).find((node) => node.id === "task:task_1");
    expect(task?.state).toBe("attention");
    expect(task?.nextAction).toBe("等待主人或平台复核");
    expect(task?.summary).toContain("人工");
    expect(progress.nextAction).toBe("等待主人或平台复核");
  });

  it("maps known raw action codes to Chinese and never echoes unknown codes", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [
          {
            id: "task_resubmit", title: "喂食",
            evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
            verifications: [{
              id: "vf_rs", version: 1, fulfillmentState: "INSUFFICIENT",
              reason: "照片太暗", recommendedAction: "REQUEST_RESUBMISSION",
              createdAt: "2026-01-02T00:20:00.000Z",
            }],
            issues: [],
          },
          {
            id: "task_unknown", title: "换水",
            evidences: [{ id: "ev_2", receivedAt: "2026-01-02T00:11:00.000Z" }],
            verifications: [{
              id: "vf_unknown", version: 1, fulfillmentState: "INSUFFICIENT",
              reason: "光线不足", recommendedAction: "WEIRD_INTERNAL_CODE_XYZ",
              createdAt: "2026-01-02T00:21:00.000Z",
            }],
            issues: [],
          },
        ],
      }],
    };
    const nodes = flatten(buildOrderProgress(order).nodes);
    const known = nodes.find((node) => node.id === "verification:vf_rs");
    const unknown = nodes.find((node) => node.id === "verification:vf_unknown");
    const knownText = `${known?.summary ?? ""} ${known?.nextAction ?? ""}`;
    const unknownText = `${unknown?.summary ?? ""} ${unknown?.nextAction ?? ""}`;
    // Known recommended action surfaces clear Chinese, no raw code.
    expect(knownText).toContain("补充材料后重新提交");
    expect(knownText).not.toContain("REQUEST_RESUBMISSION");
    // Unknown code is never echoed; falls back to a neutral todo.
    expect(unknownText).not.toContain("WEIRD_INTERNAL_CODE_XYZ");
    expect(unknownText).toMatch(/处理待办/);
  });

  it("distinguishes a genuine correction from a pending human review and surfaces the INSUFFICIENT reason", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [
          {
            id: "task_correct", title: "喂食", sequenceNo: 1,
            evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
            verifications: [{
              id: "vf_c", version: 1, fulfillmentState: "INSUFFICIENT",
              reason: "空碗状态不清晰", createdAt: "2026-01-02T00:20:00.000Z",
            }],
            issues: [],
          },
          {
            id: "task_review", title: "换水", sequenceNo: 2,
            evidences: [{ id: "ev_2", receivedAt: "2026-01-02T00:12:00.000Z" }],
            verifications: [{
              id: "vf_r", version: 1, fulfillmentState: "HUMAN_REVIEW",
              reason: "疑似重复", createdAt: "2026-01-02T00:22:00.000Z",
            }],
            issues: [],
          },
        ],
      }],
    };
    const nodes = flatten(buildOrderProgress(order).nodes);
    const correct = nodes.find((node) => node.id === "task:task_correct");
    const review = nodes.find((node) => node.id === "task:task_review");
    // Correction shows the real INSUFFICIENT reason and asks for resubmission.
    expect(correct?.state).toBe("attention");
    expect(correct?.summary).toContain("空碗状态不清晰");
    expect(correct?.nextAction).toBe("补交材料重新核验");
    // Human review is not a failure and drives a review wait.
    expect(review?.state).toBe("attention");
    expect(review?.nextAction).toBe("等待主人或平台复核");
    expect(review?.summary).not.toContain("未通过");
  });

  it("shows full support (done) once a prior INSUFFICIENT issue is resolved", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z", checkoutAt: "2026-01-02T00:50:00.000Z",
        tasks: [{
          id: "task_1", title: "铲屎", sequenceNo: 1, status: "SUBMITTED", submittedAt: "2026-01-02T00:40:00.000Z",
          evidences: [
            { id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" },
            { id: "ev_2", receivedAt: "2026-01-02T00:40:00.000Z" },
          ],
          verifications: [
            { id: "vf_1", version: 1, fulfillmentState: "INSUFFICIENT", reason: "太暗", createdAt: "2026-01-02T00:20:00.000Z" },
            { id: "vf_2", version: 2, fulfillmentState: "EVIDENCE_SUPPORTED", createdAt: "2026-01-02T00:45:00.000Z" },
          ],
          issues: [{ id: "is_1", status: "RESOLVED", taskId: "task_1", resubmissionCount: 1, createdAt: "2026-01-02T00:25:00.000Z" }],
        }],
      }],
      reportsV13: [{ id: "rp_1", version: 1, status: "ACCEPTED", createdAt: "2026-01-02T01:00:00.000Z", acceptedAt: "2026-01-02T01:10:00.000Z" }],
      payment: { paid: true, simulated: true, amountCents: 12000, paidAt: "2026-01-02T02:00:00.000Z" },
    };
    const progress = buildOrderProgress(order);
    const task = flatten(progress.nodes).find((node) => node.id === "task:task_1");
    expect(task?.state).toBe("done");
    expect(task?.nextAction).toBe("查看通过结果");
    // No pending human review or correction blocking nextAction.
    expect(progress.nextAction).not.toBe("补充材料后重新提交");
    expect(progress.nextAction).toBeNull();
  });

  it("does not ignore an open manual issue even with a pass verification present", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_1", title: "喂食", sequenceNo: 1, status: "SUBMITTED", submittedAt: "2026-01-02T00:40:00.000Z",
          evidences: [{ id: "ev_1", receivedAt: "2026-01-02T00:10:00.000Z" }],
          verifications: [
            { id: "vf_1", version: 1, fulfillmentState: "EVIDENCE_SUPPORTED", createdAt: "2026-01-02T00:45:00.000Z" },
          ],
          // A still-open manual issue means the item is not actually resolved yet.
          issues: [{ id: "is_open", status: "OPEN", taskId: "task_1", reason: "主人质疑材料", createdAt: "2026-01-02T00:30:00.000Z" }],
        }],
      }],
    };
    const progress = buildOrderProgress(order);
    const task = flatten(progress.nodes).find((node) => node.id === "task:task_1");
    expect(task?.state).toBe("attention");
    expect(task?.state).not.toBe("done");
    expect(task?.summary).toContain("需要补正");
    expect(task?.summary).toContain("主人质疑材料");
    expect(task?.nextAction).toBe("补交材料重新核验");
    expect(progress.nextAction).toBe("补充材料后重新提交");
  });

  it("references the actual task id from issues, not the issue id", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_real", title: "喂食",
          evidences: [], verifications: [],
          issues: [{ id: "issue_1", status: "OPEN", taskId: "task_real", reason: "照片缺失", createdAt: "2026-01-02T00:30:00.000Z" }],
        }],
      }],
    };
    const issue = flatten(buildOrderProgress(order).nodes).find((node) => node.id === "issue:issue_1");
    expect(issue?.references[0]?.kind).toBe("task");
    expect(issue?.references[0]?.id).toBe("task_real");
    expect(issue?.summary).toContain("照片缺失");
  });

  it("keeps a pending visit with a null timestamp and never fakes arrival from plannedStart", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{ id: "visit_1", plannedStart: "2026-01-02T00:00:00.000Z", tasks: [{ id: "task_1", title: "喂食", status: "PENDING" }] }],
    };
    const visit = flatten(buildOrderProgress(order).nodes).find((node) => node.id === "visit:visit_1");
    expect(visit?.state).toBe("active");
    expect(visit?.at).toBeNull();
    expect(visit?.summary).toContain("等待服务方上门");
  });

  it("uses receivedAt before capturedAt for evidence upload time", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{
        id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z",
        tasks: [{
          id: "task_1", title: "喂食",
          evidences: [{ id: "ev_1", capturedAt: "2026-01-01T23:00:00.000Z", receivedAt: "2026-01-02T00:10:00.000Z" }],
          verifications: [], issues: [],
        }],
      }],
    };
    const evidence = flatten(buildOrderProgress(order).nodes).find((node) => node.id === "evidence:ev_1");
    expect(evidence?.at).toBe("2026-01-02T00:10:00.000Z");
  });

  it("marks a completed and paid order's payment done with paidAt timestamp", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(), status: "COMPLETED",
      payment: { paid: true, simulated: true, amountCents: 12000, paidAt: "2026-01-02T12:00:00.000Z" },
      reportsV13: [{ id: "rp_1", version: 1, status: "ACCEPTED", createdAt: "2026-01-02T10:00:00.000Z", acceptedAt: "2026-01-02T11:00:00.000Z" }],
    };
    const progress = buildOrderProgress(order);
    const payment = progress.nodes.find((node) => node.id === "payment");
    expect(payment?.state).toBe("done");
    expect(payment?.at).toBe("2026-01-02T12:00:00.000Z");
    expect(payment?.summary).toContain("¥120.00");
    expect(progress.nextAction).toBeNull();
  });

  it("keeps a completed unpaid order in attention and demands payment by payment.paid only", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(), status: "COMPLETED",
      payment: { paid: false, simulated: true },
      reportsV13: [{ id: "rp_1", version: 1, status: "ACCEPTED", createdAt: "2026-01-02T10:00:00.000Z", acceptedAt: "2026-01-02T11:00:00.000Z" }],
    };
    const progress = buildOrderProgress(order);
    const payment = progress.nodes.find((node) => node.id === "payment");
    expect(payment?.state).toBe("attention");
    expect(payment?.summary).toContain("模拟钱包支付仍未完成");
    expect(payment?.at).toBeNull();
    expect(progress.nextAction).toBe("完成模拟钱包支付");
  });

  it("does not demand payment before the finished order even with paidPaymentId hint", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(), status: "IN_PROGRESS", paidPaymentId: "pay_hint", payment: { paid: false },
    };
    const progress = buildOrderProgress(order);
    const payment = progress.nodes.find((node) => node.id === "payment");
    expect(payment?.state).toBe("pending");
    expect(payment?.nextAction).toBeNull();
    expect(progress.nextAction).toBeNull();
  });

  it("shows a DRAFT report as generated draft, not submitted or accepted", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      visitsV13: [{ id: "visit_1", checkinAt: "2026-01-02T00:00:00.000Z", checkoutAt: "2026-01-02T00:30:00.000Z", tasks: [] }],
      reportsV13: [{ id: "rp_1", version: 1, status: "DRAFT", createdAt: "2026-01-02T10:00:00.000Z", acceptedAt: null }],
    };
    const progress = buildOrderProgress(order);
    const report = progress.nodes.find((node) => node.id === "report");
    expect(report?.summary).toContain("草稿");
    expect(report?.summary).not.toContain("主人验收");
    expect(report?.nextAction).toBe("等待服务方提交服务报告");
    // No owner-acceptance child should appear for a mere draft.
    expect(report?.children.some((child) => child.id.endsWith(":accept"))).toBe(false);
    expect(progress.nextAction).not.toBe("确认服务报告");
  });

  it("marks a cancelled order, reads cancellation reason, and keeps pending complaint actionable", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      status: "CANCELLED",
      visitsV13: [{ id: "visit_1", plannedStart: "2026-01-02T00:00:00.000Z", tasks: [{ id: "task_1", title: "喂食" }] }],
      eventsV13: [{
        id: "evt_1", eventType: "ORDER_STATUS_CANCELLED", actorType: "OWNER",
        payload: { reason: "行程变化，需要退款", secret: "never-show" }, createdAt: "2026-01-03T00:00:00.000Z",
      }],
      complaints: [{ id: "cp_1", complaintNo: "C-1", status: "SUBMITTED", createdAt: "2026-01-03T01:00:00.000Z" }],
    };
    const progress = buildOrderProgress(order);
    const nodes = flatten(progress.nodes);
    const cancel = nodes.find((node) => node.id === "cancelled");
    expect(cancel?.at).toBe("2026-01-03T00:00:00.000Z");
    expect(cancel?.actorLabel).toBe("主人");
    expect(cancel?.summary).toContain("行程变化，需要退款");
    expect(cancel?.summary).not.toContain("never-show");
    // Future stages are frozen, not done.
    expect(nodes.find((node) => node.id === "task:task_1")?.state).toBe("cancelled");
    // A pending refund complaint stays visible and drives nextAction.
    const complaint = nodes.find((node) => node.id === "complaint:cp_1");
    expect(complaint?.state).toBe("active");
    expect(progress.nextAction).toBe("等待售后处理结果");
  });

  it("extracts cancellation reason from ORDER_CANCELLED even when an earlier bare ORDER_STATUS_CANCELLED exists", () => {
    const order: OrderProgressInput = {
      ...confirmedBase(),
      status: "CANCELLED",
      eventsV13: [
        {
          id: "evt_status", eventType: "ORDER_STATUS_CANCELLED", actorType: "OWNER",
          payload: { from: "PROVIDER_PENDING", to: "CANCELLED" }, createdAt: "2026-01-03T00:00:00.000Z",
        },
        {
          id: "evt_cancel", eventType: "ORDER_CANCELLED", actorType: "ADMIN",
          payload: { reason: "行程临时改期，服务方尚未接单先取消" }, createdAt: "2026-01-03T00:00:00.010Z",
        },
      ],
    };
    const cancel = flatten(buildOrderProgress(order).nodes).find((node) => node.id === "cancelled");
    expect(cancel?.actorLabel).toBe("平台");
    expect(cancel?.summary).toContain("行程临时改期，服务方尚未接单先取消");
  });

  it("does not invent timestamps or stages for a bare draft order", () => {
    const progress = buildOrderProgress({ id: "order_2", status: "DRAFT", priceCents: 5000 });
    expect(progress.nodes.some((node) => node.phase === "visit")).toBe(false);
    expect(progress.nodes.some((node) => node.phase === "report")).toBe(false);
    expect(flatten(progress.nodes).every((node) => node.at === null)).toBe(true);
    expect(progress.nextAction).toBe("确认照护方案");
  });
});
