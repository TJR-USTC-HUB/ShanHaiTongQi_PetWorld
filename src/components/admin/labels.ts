export const orderStatusLabels: Record<string, string> = {
  DRAFT: "需求草稿", NEEDS_INFO: "待补资料", PLAN_REVIEW: "待确认方案",
  PROVIDER_PENDING: "待服务方接单", CONFIRMED: "已确认", IN_PROGRESS: "服务中",
  SUBMITTED: "服务记录已提交", ACCEPTANCE_PENDING: "待主人验收",
  COMPLETED: "已完成", ARCHIVED: "已归档", CANCELLED: "已取消",
};
export const orderSourceLabels: Record<string, string> = {
  PLATFORM_MATCHED: "平台撮合", MERCHANT_OWNED: "商家自有",
};
export const taskStatusLabels: Record<string, string> = {
  PENDING: "待执行", IN_PROGRESS: "进行中", SUBMITTED: "已提交",
};
export const fulfillmentLabels: Record<string, string> = {
  SELF_REPORTED: "已记录，待核验", EVIDENCE_SUPPORTED: "证据支持本项记录",
  INSUFFICIENT: "证据不足", INCONSISTENT: "记录不一致",
  HUMAN_REVIEW: "待人工复核", HUMAN_CONFIRMED: "人工已确认",
};
export const issueStatusLabels: Record<string, string> = {
  OPEN: "待处理", WAITING_RESUBMISSION: "等待补证", RECHECKING: "重新核验中",
  HUMAN_REVIEW: "待人工复核", RESOLVED: "已处理", UNRESOLVED: "仍未解决",
};
export const reportStatusLabels: Record<string, string> = {
  DRAFT: "草稿", READY_FOR_REVIEW: "待验收", ACCEPTED: "已验收", DISPUTED: "存在争议",
};
export const contractStatusLabels: Record<string, string> = {
  DRAFT: "草案", OWNER_APPROVED: "主人已确认", PROVIDER_ACCEPTED: "服务方已接受",
  ACTIVE: "已生效", SUPERSEDED: "已被新版本替代",
};
export const evidenceRoleLabels: Record<string, string> = {
  BEFORE: "前图", AFTER: "后图", SINGLE: "现场照片",
};
export const evidenceSourceLabels: Record<string, string> = {
  SYSTEM_CAMERA: "系统相机", CAPTURE_FLOW_BOUND: "站内采集",
  SUPPLEMENTAL_UPLOAD: "补充上传", SOURCE_UNVERIFIED: "来源未核实",
};
export const eventLabels: Record<string, string> = {
  ORDER_CREATED: "订单已创建",
  REQUEST_CONFIRMED: "主人已确认需求", REQUEST_UPDATED: "照护需求已更新",
  CONVERSATION_REQUEST_SYNCED: "对话需求已同步", SERVICE_ADDRESS_SELECTED: "已选择服务地址",
  CONTRACT_DETAILS_UPDATED: "照护资料已补充", CONTRACT_DRAFTED: "照护方案草案已生成",
  CONTRACT_OWNER_CONFIRMED: "主人已确认方案", CONTRACT_PROVIDER_CONFIRMED: "服务方已确认方案",
  PROVIDER_SELECTED: "主人已选择服务方", PROVIDER_ACCEPTED: "服务方已接单",
  PROVIDER_DEPARTED: "服务方已出发", TASKS_GENERATED: "照护任务已生成",
  CHECKIN_SUBMITTED: "已提交签到", CHECKOUT_SUBMITTED: "已提交签退",
  TASK_SUBMITTED: "已提交任务记录", TASK_VERIFIED: "任务已核验",
  EVIDENCE_SUBMITTED: "已上传现场证据", EVIDENCE_WITHDRAWN: "已撤回现场证据", ISSUE_OPENED: "已创建异常工单",
  ISSUE_RESOLVED: "异常工单已处理", ISSUE_HUMAN_DECISION: "人工已处理工单",
  AGENT_CHECK_FINDING_RECORDED: "已保存核验记录", AGENT_ISSUE_OPENED: "智能助手已创建工单",
  AGENT_NOTIFICATION_SENT: "智能助手已发送通知", AGENT_REPORT_DRAFT_WRITTEN: "服务报告草案已生成",
  REPORT_CORRECTED_BY_ADMIN: "后台已生成更正版报告",
  REPORT_ACCEPTED: "主人已验收报告", ORDER_PAID: "模拟支付已确认",
  COMPLAINT_SUBMITTED: "投诉已提交", COMPLAINT_ACCEPTED: "投诉已受理",
  COMPLAINT_INFO_REQUESTED: "已请求补充投诉资料", COMPLAINT_MESSAGE_SENT: "投诉有新消息",
  COMPLAINT_ANSWERED: "投诉已有人工结论", COMPLAINT_REOPENED: "投诉重新打开",
  COMPLAINT_CLOSED: "投诉已结案", COMPLAINT_AUTO_CLOSED: "投诉已按时限结案",
  COMPLAINT_WITHDRAWN: "投诉已撤回", COMPLAINT_PROVIDER_UPHELD_RECORDED: "服务方成立投诉次数已记录",
};
export function label(map: Record<string, string>, value: string | null | undefined, unknown = "待核实") {
  return value ? map[value] ?? unknown : unknown;
}
