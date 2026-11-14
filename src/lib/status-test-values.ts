import type { BillingState, FulfillmentState, IssueStatus, LocationState, OrderSource, OrderStatus, ReportStatus, TaskStatus } from "@/lib/contracts";

export const ORDER_STATUSES = ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED", "ARCHIVED", "CANCELLED"] as const satisfies readonly OrderStatus[];
export const ORDER_SOURCES = ["MERCHANT_OWNED", "PLATFORM_MATCHED"] as const satisfies readonly OrderSource[];
export const TASK_STATUSES = ["PENDING", "IN_PROGRESS", "SUBMITTED"] as const satisfies readonly TaskStatus[];
export const ISSUE_STATUSES = ["OPEN", "WAITING_RESUBMISSION", "RECHECKING", "HUMAN_REVIEW", "RESOLVED", "UNRESOLVED"] as const satisfies readonly IssueStatus[];
export const REPORT_STATUSES = ["DRAFT", "READY_FOR_REVIEW", "ACCEPTED", "DISPUTED"] as const satisfies readonly ReportStatus[];
export const FULFILLMENT_STATES = ["SELF_REPORTED", "EVIDENCE_SUPPORTED", "INSUFFICIENT", "INCONSISTENT", "HUMAN_REVIEW", "HUMAN_CONFIRMED"] as const satisfies readonly FulfillmentState[];
export const LOCATION_STATES = ["LOCATION_PLAUSIBLE", "LOCATION_UNVERIFIED", "LOCATION_FLAGGED"] as const satisfies readonly LocationState[];
export const BILLING_STATES = ["SIMULATED", "INVOICED", "PAID", "CANCELLED"] as const satisfies readonly BillingState[];
