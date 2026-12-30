/** V1.3 shared contracts between product system (A) and AI/verification (B). */

export type OrderSource = 'MERCHANT_OWNED' | 'PLATFORM_MATCHED';
export type OrderStatus =
  | 'DRAFT' | 'NEEDS_INFO' | 'PLAN_REVIEW' | 'PROVIDER_PENDING'
  | 'CONFIRMED' | 'IN_PROGRESS' | 'SUBMITTED'
  | 'ACCEPTANCE_PENDING' | 'COMPLETED' | 'ARCHIVED' | 'CANCELLED';
export type IssueStatus = 'OPEN' | 'WAITING_RESUBMISSION' | 'RECHECKING' | 'HUMAN_REVIEW' | 'RESOLVED' | 'UNRESOLVED';
export type FulfillmentState = 'SELF_REPORTED' | 'EVIDENCE_SUPPORTED' | 'INSUFFICIENT' | 'INCONSISTENT' | 'HUMAN_REVIEW' | 'HUMAN_CONFIRMED';
export type LocationState = 'LOCATION_PLAUSIBLE' | 'LOCATION_UNVERIFIED' | 'LOCATION_FLAGGED';
export type BillingState = 'SIMULATED' | 'INVOICED' | 'PAID' | 'CANCELLED';
export type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'SUBMITTED';
export type ReportStatus = 'DRAFT' | 'READY_FOR_REVIEW' | 'ACCEPTED' | 'DISPUTED';
export type EvidenceSourceState = 'CAPTURE_FLOW_BOUND' | 'SYSTEM_CAMERA' | 'SUPPLEMENTAL_UPLOAD' | 'SOURCE_UNVERIFIED' | 'SOURCE_FLAGGED';
export type EvidenceRole = 'BEFORE' | 'AFTER' | 'SINGLE';
export type VerificationStatus = 'PENDING' | 'COMPLETED';
export type ExceptionType = 'MISSING_EVIDENCE' | 'DUPLICATE_MEDIA' | 'LOCATION_CONFLICT' | 'TIME_CONFLICT' | 'PET_SAFETY_CONCERN';
export type AgentActionState = 'REQUESTED' | 'SUCCEEDED' | 'FAILED';
export type ServiceType = 'PET_HOME_VISIT' | 'CAT_HOME_VISIT' | 'PET_GROOMING' | 'DOG_WALKING';
export type CaptureTokenStatus = 'ISSUED' | 'CONSUMED' | 'EXPIRED';
export type CheckinMethod = 'GPS' | 'MANUAL_CHECKIN';

export interface SourceSpan { field: string; text: string; source: string; }
export interface ParsedRequest { requestId: string; known: Record<string, unknown>; missingRequired: string[]; ownerQuestions: string[]; sourceSpans: SourceSpan[]; }
export interface ContractTask {
  code: string; title: string; instruction: string; requiredEvidence: EvidenceRole[];
  verificationQuestions?: Array<import('zod').z.infer<typeof import('./agent').contractQuestionSchema>>;
  sourceRef?: Record<string, unknown>;
  required?: boolean;
  evidenceRequirements?: import('./agent').ContractEvidence[];
  sources?: import('./agent').ContractSource[];
  checks?: import('./capabilities').CapabilityCheck[];
}
type CareContractAdditions = Partial<Omit<import('zod').z.infer<typeof import('./agent').careContractDraftObjectSchema>, 'orderId' | 'version' | 'schemaVersion' | 'tasks' | 'contentHash'>>;
export interface CareContractDraft extends CareContractAdditions { orderId: string; version: number; schemaVersion: string; tasks: ContractTask[]; contentHash: string; }
export interface VerificationResult { taskId: string; contractVersion: number; evidenceIds: string[]; ruleFindings: string[]; fulfillmentState: FulfillmentState; reason?: string; recommendedAction?: 'REQUEST_RESUBMISSION' | 'HUMAN_REVIEW' | 'ACCEPT'; modelVersion?: string; }
export interface ReportItem { taskId: string; evidenceIds: string[]; verificationIds: string[]; issueIds: string[]; fulfillmentState: FulfillmentState; note?: string; }
export interface ReportSnapshot { orderId: string; contractVersion: number; items: ReportItem[]; state: ReportStatus; generatedAt: string; summary?: string; generationMode?: 'model' | 'rule'; }
export interface OrderContext { orderId: string; source: OrderSource; ownerId: string; petId: string; providerId?: string; sitterId?: string; status: OrderStatus; district?: string; serviceType?: ServiceType; contractVersion?: number; }
export interface TaskContext { taskId: string; orderId: string; visitId: string; code: string; status: TaskStatus; contractVersion: number; requiredEvidence: EvidenceRole[]; }
export interface EvidenceMetadata { evidenceId: string; orderId: string; visitId: string; taskId: string; uploaderId: string; role: EvidenceRole; sourceState: EvidenceSourceState; sha256: string; receivedAt: string; }
export interface IssueContext { issueId: string; orderId: string; taskId?: string; type: ExceptionType; status: IssueStatus; reason: string; }

export interface OrderDomainServices {
  readOrderContext(orderId: string, actorId: string): Promise<OrderContext>;
  saveParsedRequest(requestId: string, actorId: string, parsed: ParsedRequest, idempotencyKey: string): Promise<{ requestId: string }>;
  writeContractDraft(orderId: string, actorId: string, draft: CareContractDraft, idempotencyKey: string): Promise<{ contractId: string; version: number }>;
  listCandidateProviders(orderId: string, actorId: string): Promise<Array<{ providerId: string; distanceM: number; demo: boolean }>>;
  generateVisitAndTasks(orderId: string, actorId: string, contractVersion: number, idempotencyKey: string): Promise<{ visitId: string; taskIds: string[] }>;
  readTask(taskId: string, actorId: string): Promise<TaskContext>;
  readEvidenceMetadata(taskId: string, actorId: string): Promise<EvidenceMetadata[]>;
  writeVerification(taskId: string, actorId: string, result: VerificationResult, idempotencyKey: string): Promise<{ verificationId: string }>;
  openIssue(input: { orderId: string; taskId?: string; type: ExceptionType; reason: string }, actorId: string, idempotencyKey: string): Promise<IssueContext>;
  requestEvidenceFix(issueId: string, actorId: string, reason: string, idempotencyKey: string): Promise<{ notificationId: string }>;
  updateIssue(issueId: string, actorId: string, status: IssueStatus, resolution: string | undefined, idempotencyKey: string): Promise<IssueContext>;
  updateTask(taskId: string, actorId: string, status: TaskStatus, idempotencyKey: string): Promise<TaskContext>;
  writeReportDraft(orderId: string, actorId: string, report: ReportSnapshot, idempotencyKey: string): Promise<{ reportId: string; version: number }>;
  appendOrderEvent(orderId: string, actorId: string, eventType: string, payload: Record<string, unknown>, idempotencyKey: string, traceId: string): Promise<{ eventId: string }>;
}

export const ORDER_STATUSES: readonly OrderStatus[] = ['DRAFT','NEEDS_INFO','PLAN_REVIEW','PROVIDER_PENDING','CONFIRMED','IN_PROGRESS','SUBMITTED','ACCEPTANCE_PENDING','COMPLETED','ARCHIVED','CANCELLED'];
export const V1_3_ORDER_CONCEPTS = { serviceType: 'CAT_HOME_VISIT', billingCurrency: 'CNY', billingUnit: 'cents' } as const;

export * from './agent';
export * from './conversation';
export * from './care-contract';
export * from './capabilities';
export * from './service-address';
export * from './service-type';
export * from './acceptance-gates';
