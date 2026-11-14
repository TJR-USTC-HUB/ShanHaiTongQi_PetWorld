import type { BillingState, FulfillmentState, IssueStatus, LocationState, OrderSource, OrderStatus, ReportStatus, TaskStatus } from "@/lib/contracts";

export const orderStatusLabels: Record<OrderStatus, string> = {
  DRAFT: "草稿",
  NEEDS_INFO: "待补充信息",
  PLAN_REVIEW: "待确认方案",
  PROVIDER_PENDING: "等待宠托师确认",
  CONFIRMED: "已接单",
  IN_PROGRESS: "服务进行中",
  SUBMITTED: "任务已提交",
  ACCEPTANCE_PENDING: "待主人验收",
  COMPLETED: "已完成",
  ARCHIVED: "已归档",
  CANCELLED: "已取消",
};

export const orderSourceLabels: Record<OrderSource, string> = {
  MERCHANT_OWNED: "商家自有单",
  PLATFORM_MATCHED: "平台撮合单",
};

export const taskStatusLabels: Record<TaskStatus, string> = {
  PENDING: "待开始",
  IN_PROGRESS: "进行中",
  SUBMITTED: "已提交",
};

export const issueStatusLabels: Record<IssueStatus, string> = {
  OPEN: "待处理",
  WAITING_RESUBMISSION: "待补证",
  RECHECKING: "重新核验中",
  HUMAN_REVIEW: "待人工确认",
  RESOLVED: "已解决",
  UNRESOLVED: "未解决",
};

export const reportStatusLabels: Record<ReportStatus, string> = {
  DRAFT: "报告草稿",
  READY_FOR_REVIEW: "待查看",
  ACCEPTED: "已验收",
  DISPUTED: "有异议",
};

export const fulfillmentStateLabels: Record<FulfillmentState, string> = {
  SELF_REPORTED: "服务方已提交",
  EVIDENCE_SUPPORTED: "证据支持",
  INSUFFICIENT: "证据不足",
  INCONSISTENT: "信息不一致",
  HUMAN_REVIEW: "待人工确认",
  HUMAN_CONFIRMED: "人工确认",
};

export const locationStateLabels: Record<LocationState, string> = {
  LOCATION_PLAUSIBLE: "定位在约定区域附近",
  LOCATION_UNVERIFIED: "定位未验证",
  LOCATION_FLAGGED: "定位与约定区域偏离",
};

export const billingStateLabels: Record<BillingState, string> = {
  SIMULATED: "模拟费用",
  INVOICED: "已出账单",
  PAID: "已支付",
  CANCELLED: "已取消",
};

export function statusLabel(value: string | null | undefined): string {
  if (!value) return "未标记";
  return orderStatusLabels[value as OrderStatus]
    ?? taskStatusLabels[value as TaskStatus]
    ?? issueStatusLabels[value as IssueStatus]
    ?? reportStatusLabels[value as ReportStatus]
    ?? fulfillmentStateLabels[value as FulfillmentState]
    ?? locationStateLabels[value as LocationState]
    ?? billingStateLabels[value as BillingState]
    ?? value;
}

export const activeOrderStatuses: readonly OrderStatus[] = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED"];
