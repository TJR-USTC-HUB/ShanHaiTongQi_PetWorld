import { z } from "zod";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { Prisma, ProviderStatus, type ProviderApplication } from "@prisma/client";
import { prisma } from "@/server/db";
import { recordAdminAction } from "./audit";
import { AdminAuthError } from "./auth";
import { assertRuntimeAvailable, ManagedStateError } from "./managed-state";
import { isDemoSuper } from "./demo";
import { areaCentre } from "@/lib/regions";
import { adminListFields, createdAtRange, dateRangeError, isOrderedDateRange, listPagination } from "./list-query";

/** 与种子里的全能宠托师一致：服务半径近似不限（数据库 Int 上限内）。 */
const ALL_RADIUS_M = 2_000_000_000;

export type ReviewStatus = "PENDING" | "NEEDS_MORE_INFO" | "APPROVED" | "REJECTED";
export type ReviewAction = "APPROVE" | "REQUEST_MORE" | "REJECT";
export type ReviewChecklist = {
  profile: boolean;
  location: boolean;
  pricing: boolean;
  health: boolean;
  experience: boolean;
  history: boolean;
};
export class AdminReviewError extends Error {
  constructor(public readonly code: "NOT_FOUND" | "CONFLICT" | "INVALID_INPUT", message: string, public readonly status: number) { super(message); }
}

const checklistKeys: (keyof ReviewChecklist)[] = ["profile", "location", "pricing", "health", "experience", "history"];
const toStatus = (status: ProviderStatus): ReviewStatus =>
  status === ProviderStatus.needs_more_info ? "NEEDS_MORE_INFO" : status.toUpperCase() as ReviewStatus;
const fromStatus: Record<ReviewStatus, ProviderStatus> = {
  PENDING: ProviderStatus.pending, NEEDS_MORE_INFO: ProviderStatus.needs_more_info,
  APPROVED: ProviderStatus.approved, REJECTED: ProviderStatus.rejected,
};

function missingRequirements(application: ProviderApplication, document: { applicantId: string; status: string } | null) {
  const missing: string[] = [];
  if (!application.profileId || !application.serviceTypes.length || !application.species.length || !application.districts.length) missing.push("基本资料");
  if (application.originLatitude == null || application.originLongitude == null || application.serviceRadiusM == null) missing.push("出发点与服务半径");
  if (!Array.isArray(application.tierPricing) || !application.tierPricing.length) missing.push("阶梯报价");
  if (!application.bio.trim()) missing.push("经验说明");
  if (!document || document.applicantId !== application.applicantId || !["SUBMITTED", "ACCEPTED"].includes(document.status) ||
    !application.healthReportIssuedAt || !application.healthReportExpiresAt ||
    application.healthReportExpiresAt.getTime() <= Date.now()) missing.push("有效体检报告");
  return missing;
}

async function itemProjection(application: ProviderApplication, names: Map<string, { displayName: string; avatarUrl: string | null }>) {
  const applicant = names.get(application.applicantId);
  return {
    id: application.id, applicantId: application.applicantId, applicantName: applicant?.displayName ?? "申请人",
    avatarUrl: applicant?.avatarUrl ?? null, profileId: application.profileId,
    serviceTypes: application.serviceTypes, species: application.species, districts: application.districts,
    priceText: application.priceText, bio: application.bio, status: toStatus(application.status),
    version: application.version, createdAt: application.createdAt, updatedAt: application.updatedAt,
    reviewReason: application.reviewReason,
  };
}

export const adminReviewsListSchema = z.object({
  ...adminListFields,
  status: z.enum(["PENDING", "NEEDS_MORE_INFO", "APPROVED", "REJECTED"]).optional(),
  district: z.string().trim().min(1).max(80).optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "status"]).optional(),
}).refine(isOrderedDateRange, dateRangeError);

export async function listReviewApplications(input: Partial<z.infer<typeof adminReviewsListSchema>>) {
  const { page, pageSize, skip } = listPagination(input);
  const { status, district, sortBy = "updatedAt", sortDir = "desc" } = input;
  const createdAt = createdAtRange(input);
  const where: Prisma.ProviderApplicationWhereInput = {
    ...(status ? { status: fromStatus[status] } : {}),
    ...(district ? { districts: { has: district } } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
  const all = await prisma.providerApplication.findMany({ where, orderBy: [{ [sortBy]: sortDir }, { id: sortDir }] });
  const nameRows = await prisma.user.findMany({ where: { id: { in: all.map((row) => row.applicantId) } }, select: { id: true, displayName: true, avatarUrl: true } });
  const names = new Map(nameRows.map((row) => [row.id, { displayName: row.displayName, avatarUrl: row.avatarUrl }]));
  const term = input.q?.trim().toLowerCase() ?? "";
  const matched = term ? all.filter((row) =>
    row.id.toLowerCase().includes(term) ||
    names.get(row.applicantId)?.displayName.toLowerCase().includes(term) ||
    row.districts.some((area) => area.toLowerCase().includes(term))) : all;
  const items = await Promise.all(matched.slice(skip, skip + pageSize).map((row) => itemProjection(row, names)));
  return { items, total: matched.length, page, pageSize };
}

export async function getReviewApplication(id: string) {
  const application = await prisma.providerApplication.findUnique({ where: { id }, include: { documents: { orderBy: { createdAt: "desc" } }, reviewLogs: { orderBy: { createdAt: "desc" } } } });
  if (!application) throw new AdminReviewError("NOT_FOUND", "申请不存在", 404);
  const [applicant, profile, healthDocument] = await Promise.all([
    prisma.user.findUnique({ where: { id: application.applicantId }, select: { id: true, displayName: true, avatarUrl: true } }),
    application.profileId ? prisma.providerProfile.findUnique({ where: { id: application.profileId } }) : null,
    application.healthReportMediaId ? prisma.providerDocument.findUnique({ where: { id: application.healthReportMediaId } }) : null,
  ]);
  const names = new Map(applicant ? [[applicant.id, { displayName: applicant.displayName, avatarUrl: applicant.avatarUrl }]] : []);
  const selected = healthDocument && healthDocument.applicantId === application.applicantId ? healthDocument : null;
  const documents = [...application.documents, ...(selected && !application.documents.some((doc) => doc.id === selected.id) ? [selected] : [])].map((doc) => ({
    id: doc.id, type: doc.type, status: doc.status, mimeType: doc.mimeType, originalName: doc.originalName,
    issuedAt: doc.issuedAt, expiresAt: doc.expiresAt,
    previewUrl: `/api/admin/reviews/${application.id}/documents/${doc.id}`,
  }));
  return {
    application: {
      ...await itemProjection(application, names),
      originLatitude: application.originLatitude, originLongitude: application.originLongitude,
      serviceRadiusM: application.serviceRadiusM, tierPricing: application.tierPricing,
      healthReportIssuedAt: application.healthReportIssuedAt, healthReportExpiresAt: application.healthReportExpiresAt,
      missingRequirements: missingRequirements(application, selected),
      isListed: profile?.isListed ?? false,
      suspendedAt: profile?.suspendedAt ?? null, upheldComplaintCount: profile?.upheldComplaintCount ?? 0,
    },
    documents,
    reviewLogs: application.reviewLogs.map((log) => ({
      id: log.id, applicationVersion: log.applicationVersion, adminId: log.adminId,
      action: log.action, checklist: log.checklist, reason: log.reason, createdAt: log.createdAt,
    })),
  };
}

async function assertApplicationActive(applicationId: string, db: Prisma.TransactionClient = prisma) {
  try {
    await assertRuntimeAvailable("provider-applications", applicationId, {}, db as unknown as Parameters<typeof assertRuntimeAvailable>[3]);
  } catch (error) {
    if (error instanceof ManagedStateError) throw new AdminReviewError("CONFLICT", "该服务方申请已归档，请先恢复后再操作", 409);
    throw error;
  }
}

export async function decideReviewApplication(input: {
  applicationId: string; adminId: string; action: ReviewAction; version: number;
  checklist: ReviewChecklist; reason?: string; idempotencyKey: string;
}) {
  const demoAdmin = await isDemoSuper(input.adminId);
  const prior = await prisma.providerReviewLog.findUnique({ where: { applicationId_idempotencyKey: { applicationId: input.applicationId, idempotencyKey: input.idempotencyKey } } });
  if (prior) {
    if (prior.action !== input.action || prior.applicationVersion !== input.version) throw new AdminReviewError("CONFLICT", "幂等键已用于不同审核决定", 409);
    return { ...(await getReviewApplication(input.applicationId)), replayed: true };
  }
  const application = await prisma.providerApplication.findUnique({ where: { id: input.applicationId } });
  if (!application) throw new AdminReviewError("NOT_FOUND", "申请不存在", 404);
  await assertApplicationActive(application.id);
  if ((!demoAdmin && application.status !== ProviderStatus.pending) || application.version !== input.version) throw new AdminReviewError("CONFLICT", "申请状态或版本已变更，请刷新后重试", 409);
  const reason = input.reason?.trim() ?? "";
  if (!demoAdmin && input.action !== "APPROVE" && !reason) throw new AdminReviewError("INVALID_INPUT", "退回补充或不通过必须填写原因", 400);
  if (!demoAdmin && input.action === "APPROVE" && checklistKeys.some((key) => !input.checklist[key])) throw new AdminReviewError("INVALID_INPUT", "审核清单必须逐项确认", 400);
  const document = application.healthReportMediaId ? await prisma.providerDocument.findUnique({ where: { id: application.healthReportMediaId } }) : null;
  const missing = missingRequirements(application, document);
  const profile = application.profileId ? await prisma.providerProfile.findUnique({ where: { id: application.profileId } }) : null;
  const verified = missing.length === 0 && checklistKeys.every((key) => input.checklist[key]);
  // 演示放行（demo-runtime 开启 + 超级管理员）可强制通过：资料或清单未核实也放行，并以测试资料补缺口；
  // 未核实的缺项仍写进审核日志和后台操作记录（demoOverride / missingRequirements）。已停用的服务方不在此列。
  const canList = (verified || demoAdmin) && !profile?.suspendedAt;
  const effectiveReason = reason || (demoAdmin && input.action !== "APPROVE" ? "路演演示处理" : "");
  if (input.action === "APPROVE") {
    if (!demoAdmin && missing.length) throw new AdminReviewError("INVALID_INPUT", `请先补齐：${missing.join("、")}`, 400);
    if (!demoAdmin && profile?.suspendedAt) throw new AdminReviewError("CONFLICT", "此服务方已停用，需由超级管理员先恢复", 409);
  }
  // 演示强制通过：缺出发点/服务半径的服务方原本永远进不了主人的候选名单（匹配要坐标和半径），
  // 这里按已填的服务区域取中心点、半径默认 20 公里补上，让“强制通过”的服务方真能被匹配和接单；补了什么写进审核日志。
  const demoFill: string[] = [];
  const origin = (() => {
    if (application.originLatitude != null && application.originLongitude != null) return { latitude: application.originLatitude, longitude: application.originLongitude };
    if (!demoAdmin) return undefined;
    const centre = application.districts.map((name) => areaCentre(name)).find(Boolean) ?? areaCentre("海淀区");
    if (centre) demoFill.push("出发点（取服务区域中心）");
    return centre;
  })();
  const radiusM = application.serviceRadiusM ?? (demoAdmin ? (demoFill.push("服务半径 20 公里"), 20_000) : null);
  // 强制通过（资料或清单未核实）的服务方一律设为“全能”：物种全部、区域全国、三类服务都接、半径近似不限，
  // 这样演示里任何订单都能匹配到它（与种子里的全能宠托师一致）。完整核实后通过的不改，保留专科。
  const forceAllRounder = demoAdmin && input.action === "APPROVE" && !verified;
  if (forceAllRounder) demoFill.push("设为全能（全部宠物、全国、三类服务）");
  const nextStatus = input.action === "APPROVE" ? ProviderStatus.approved : input.action === "REQUEST_MORE" ? ProviderStatus.needs_more_info : ProviderStatus.rejected;
  try {
    await prisma.$transaction(async (tx) => {
      const updated = await tx.providerApplication.updateMany({
        where: { id: application.id, version: input.version, status: application.status },
        data: { status: nextStatus, reviewReason: effectiveReason || null, reviewedBy: input.adminId, reviewedAt: new Date() },
      });
      if (updated.count !== 1) throw new AdminReviewError("CONFLICT", "申请状态或版本已变更，请刷新后重试", 409);
      if (application.profileId) {
        await tx.providerProfile.update({
          where: { id: application.profileId },
          data: {
            status: nextStatus, isListed: nextStatus === ProviderStatus.approved && canList,
            ...(nextStatus === ProviderStatus.approved ? {
              latitude: origin?.latitude ?? null, longitude: origin?.longitude ?? null,
              serviceRadiusM: forceAllRounder ? ALL_RADIUS_M : radiusM,
              ...(forceAllRounder ? { species: ["全部"], districts: ["全国"], serviceTypes: ["PET_HOME_VISIT", "PET_GROOMING", "DOG_WALKING"] } : {}),
              ...(application.tierPricing != null ? { tierPricing: application.tierPricing as Prisma.InputJsonValue } : {}),
            } : {}),
          },
        });
      }
      if (document) await tx.providerDocument.update({ where: { id: document.id }, data: { status: nextStatus === ProviderStatus.approved && !missing.includes("有效体检报告") ? "ACCEPTED" : "SUBMITTED" } });
      const log = await tx.providerReviewLog.create({
        data: { applicationId: application.id, applicationVersion: input.version, adminId: input.adminId, action: input.action,
          checklist: { ...input.checklist, demoOverride: demoAdmin, missingRequirements: missing, demoFilled: demoFill, applicationSnapshot: {
            serviceTypes: application.serviceTypes, species: application.species, districts: application.districts,
            priceText: application.priceText, bio: application.bio, originLatitude: application.originLatitude,
            originLongitude: application.originLongitude, serviceRadiusM: application.serviceRadiusM,
            tierPricing: application.tierPricing, healthReportMediaId: application.healthReportMediaId,
            healthReportIssuedAt: application.healthReportIssuedAt?.toISOString() ?? null,
            healthReportExpiresAt: application.healthReportExpiresAt?.toISOString() ?? null,
          } } as Prisma.InputJsonValue,
          reason: effectiveReason || null, idempotencyKey: input.idempotencyKey },
      });
      await tx.notificationV13.create({ data: {
        userId: application.applicantId, type: "PROVIDER_REVIEW", priority: "NORMAL",
        message: nextStatus === ProviderStatus.approved ? !canList ? "演示审核已通过；该服务方已停用，暂不可接单。" : verified ? "服务资料人工审核已通过。" : "演示强制通过：资料或清单未核实，已放行，可接单。" :
          nextStatus === ProviderStatus.needs_more_info ? `服务资料需补充：${effectiveReason}` : `服务资料未通过：${effectiveReason}`,
        traceId: randomUUID(),
      } });
      await recordAdminAction({ adminId: input.adminId, action: `PROVIDER_REVIEW_${input.action}`, targetType: "PROVIDER_APPLICATION", targetId: application.id,
        detail: { version: input.version, reviewLogId: log.id, reason: effectiveReason || null, demoOverride: demoAdmin, missingRequirements: missing, demoFilled: demoFill, canList } }, tx);
    });
  } catch (error) {
    const replay = await prisma.providerReviewLog.findUnique({ where: { applicationId_idempotencyKey: { applicationId: input.applicationId, idempotencyKey: input.idempotencyKey } } });
    if (replay && replay.action === input.action && replay.applicationVersion === input.version) return { ...(await getReviewApplication(input.applicationId)), replayed: true };
    throw error;
  }
  return { ...(await getReviewApplication(input.applicationId)), replayed: false };
}

type DocStatus = "SUBMITTED" | "ACCEPTED" | "REJECTED" | "EXPIRED";
type DocType = "HEALTH_REPORT" | "EXPERIENCE_PROOF" | "OTHER";
const DOC_MIME_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const DOC_KEY_RE = /^[A-Za-z0-9_:\-]{8,128}$/;

async function assertReviewAdmin(adminId: string, db: Prisma.TransactionClient = prisma) {
  const admin = await db.adminAccount.findUnique({ where: { id: adminId }, select: { status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || !["SUPER", "REVIEWER"].includes(admin.role)) {
    throw new AdminAuthError("FORBIDDEN", "当前后台账号没有资格材料维护权限", 403);
  }
}

function canonicalJson(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) return JSON.stringify(value);
  const rec = value as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(Object.keys(rec).sort().map((k) => [k, rec[k]])));
}

function parseOptionalDate(raw: string | null | undefined, label: string): Date | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw.trim() === "") return null;
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.getTime())) throw new AdminReviewError("INVALID_INPUT", `${label}日期格式无效`, 400);
  return parsed;
}

/**
 * 后台领域动作：维护服务方申请的资格材料状态与有效期（不伪装申请人，支持幂等与并发版本检查）。
 */
export async function maintainProviderDocumentForAdmin(input: {
  applicationId: string;
  documentId: string;
  adminId: string;
  status: DocStatus;
  expectedStatus?: DocStatus;
  issuedAt?: string | null;
  expiresAt?: string | null;
  reason: string;
  idempotencyKey: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new AdminReviewError("INVALID_INPUT", "请填写 3～500 字的材料维护原因", 400);
  if (!DOC_KEY_RE.test(input.idempotencyKey)) throw new AdminReviewError("INVALID_INPUT", "请求幂等编号无效", 400);
  const issuedAt = parseOptionalDate(input.issuedAt, "出具日期");
  const expiresAt = parseOptionalDate(input.expiresAt, "到期日期");
  if (issuedAt && expiresAt && expiresAt.getTime() <= issuedAt.getTime()) {
    throw new AdminReviewError("INVALID_INPUT", "到期日期必须晚于出具日期", 400);
  }

  const KIND = "ADMIN_PROVIDER_DOC_UPDATE";
  const jobKey = `${KIND}:${createHash("sha256").update(JSON.stringify([input.adminId, input.idempotencyKey])).digest("hex")}`;
  const normalizedInput = {
    applicationId: input.applicationId,
    documentId: input.documentId,
    status: input.status,
    expectedStatus: input.expectedStatus ?? null,
    issuedAt: issuedAt === undefined ? "__KEEP__" : issuedAt ? issuedAt.toISOString() : null,
    expiresAt: expiresAt === undefined ? "__KEEP__" : expiresAt ? expiresAt.toISOString() : null,
    reason,
    clientKey: input.idempotencyKey,
  };

  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${jobKey}))`;
    await assertReviewAdmin(input.adminId, tx);
    const prior = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
    if (prior) {
      if (prior.kind !== KIND || prior.createdByAdminId !== input.adminId || canonicalJson(prior.input) !== canonicalJson(normalizedInput)) {
        throw new AdminReviewError("CONFLICT", "该请求编号已用于不同的资格材料维护操作", 409);
      }
      return { replayed: true };
    }
    const application = await tx.providerApplication.findUnique({ where: { id: input.applicationId } });
    if (!application) throw new AdminReviewError("NOT_FOUND", "申请不存在", 404);
    await assertApplicationActive(application.id, tx);
    const document = await tx.providerDocument.findUnique({ where: { id: input.documentId } });
    if (!document || document.applicantId !== application.applicantId || (document.applicationId !== application.id && document.id !== application.healthReportMediaId)) {
      throw new AdminReviewError("NOT_FOUND", "该申请下不存在此资格材料", 404);
    }
    if (input.expectedStatus && document.status !== input.expectedStatus) {
      throw new AdminReviewError("CONFLICT", "材料状态已变更，请刷新后重试", 409);
    }
    const nextIssuedAt = issuedAt === undefined ? document.issuedAt : issuedAt;
    const nextExpiresAt = expiresAt === undefined ? document.expiresAt : expiresAt;
    if (nextIssuedAt && nextExpiresAt && nextExpiresAt.getTime() <= nextIssuedAt.getTime()) {
      throw new AdminReviewError("INVALID_INPUT", "到期日期必须晚于出具日期", 400);
    }
    await tx.providerDocument.update({
      where: { id: document.id },
      data: {
        status: input.status,
        ...(issuedAt !== undefined ? { issuedAt } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
      },
    });
    if (application.healthReportMediaId === document.id && (issuedAt !== undefined || expiresAt !== undefined)) {
      await tx.providerApplication.update({
        where: { id: application.id },
        data: {
          ...(issuedAt !== undefined ? { healthReportIssuedAt: issuedAt } : {}),
          ...(expiresAt !== undefined ? { healthReportExpiresAt: expiresAt } : {}),
        },
      });
    }
    await tx.dataMaintenanceJob.create({
      data: {
        kind: KIND,
        status: "SUCCEEDED",
        createdByAdminId: input.adminId,
        requestKey: jobKey,
        input: normalizedInput,
        preview: { previousStatus: document.status, nextStatus: input.status },
        result: { documentId: document.id, status: input.status },
      },
    });
    await recordAdminAction({
      adminId: input.adminId,
      action: "PROVIDER_DOCUMENT_MAINTAINED",
      targetType: "PROVIDER_DOCUMENT",
      targetId: document.id,
      detail: {
        applicationId: application.id,
        previousStatus: document.status,
        nextStatus: input.status,
        issuedAt: nextIssuedAt?.toISOString() ?? null,
        expiresAt: nextExpiresAt?.toISOString() ?? null,
        reason,
      },
    }, tx);
    return { replayed: false };
  });

  return { ...(await getReviewApplication(input.applicationId)), replayed: result.replayed };
}

/**
 * 后台领域动作：管理员为服务方申请补充资格材料（原件写入私有目录，计算 SHA-256，保留审计）。
 */
export async function supplementProviderDocumentForAdmin(input: {
  applicationId: string;
  adminId: string;
  type: DocType;
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  issuedAt?: string | null;
  expiresAt?: string | null;
  setAsHealthReport?: boolean;
  reason: string;
  idempotencyKey: string;
}) {
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 500) throw new AdminReviewError("INVALID_INPUT", "请填写 3～500 字的补充材料原因", 400);
  if (!DOC_KEY_RE.test(input.idempotencyKey)) throw new AdminReviewError("INVALID_INPUT", "请求幂等编号无效", 400);
  const ext = DOC_MIME_EXT[input.mimeType];
  if (!ext || input.buffer.byteLength === 0 || input.buffer.byteLength > 10 * 1024 * 1024) {
    throw new AdminReviewError("INVALID_INPUT", "仅支持不超过 10MB 的 PDF、JPEG、PNG 或 WebP 材料", 400);
  }
  const issuedAt = parseOptionalDate(input.issuedAt, "出具日期");
  const expiresAt = parseOptionalDate(input.expiresAt, "到期日期");
  if (issuedAt && expiresAt && expiresAt.getTime() <= issuedAt.getTime()) {
    throw new AdminReviewError("INVALID_INPUT", "到期日期必须晚于出具日期", 400);
  }

  await assertReviewAdmin(input.adminId);
  const sha256 = createHash("sha256").update(input.buffer).digest("hex");
  const safeName = (input.originalName.trim().replace(/[\\/:*?"<>|]+/g, "_") || `document.${ext}`).slice(0, 120);
  const KIND = "ADMIN_PROVIDER_DOC_SUPPLEMENT";
  const jobKey = `${KIND}:${createHash("sha256").update(JSON.stringify([input.adminId, input.idempotencyKey])).digest("hex")}`;
  const normalizedInput = {
    applicationId: input.applicationId,
    type: input.type,
    sha256,
    mimeType: input.mimeType,
    issuedAt: issuedAt ? issuedAt.toISOString() : null,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    setAsHealthReport: Boolean(input.setAsHealthReport),
    reason,
    clientKey: input.idempotencyKey,
  };

  const existingJob = await prisma.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
  if (existingJob) {
    if (existingJob.kind !== KIND || existingJob.createdByAdminId !== input.adminId || canonicalJson(existingJob.input) !== canonicalJson(normalizedInput)) {
      throw new AdminReviewError("CONFLICT", "该请求编号已用于不同的资格材料补充操作", 409);
    }
    return { ...(await getReviewApplication(input.applicationId)), replayed: true };
  }

  const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
  const storageKey = `provider-docs/${new Date().toISOString().slice(0, 10)}/${randomBytes(20).toString("hex")}.${ext}`;
  const fullPath = path.join(root, storageKey);
  await mkdir(path.dirname(fullPath), { recursive: true });
  const handle = await open(fullPath, "wx");
  try {
    await handle.writeFile(input.buffer);
  } finally {
    await handle.close();
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${jobKey}))`;
      await assertReviewAdmin(input.adminId, tx);
      const prior = await tx.dataMaintenanceJob.findUnique({ where: { requestKey: jobKey } });
      if (prior) {
        if (prior.kind !== KIND || prior.createdByAdminId !== input.adminId || canonicalJson(prior.input) !== canonicalJson(normalizedInput)) {
          throw new AdminReviewError("CONFLICT", "该请求编号已用于不同的资格材料补充操作", 409);
        }
        return { replayed: true, wroteDoc: false };
      }
      const application = await tx.providerApplication.findUnique({ where: { id: input.applicationId } });
      if (!application) throw new AdminReviewError("NOT_FOUND", "申请不存在", 404);
      await assertApplicationActive(application.id, tx);
      const duplicate = await tx.providerDocument.findUnique({ where: { applicantId_sha256: { applicantId: application.applicantId, sha256 } } });
      if (duplicate) throw new AdminReviewError("CONFLICT", "该申请人已上传过完全相同的资格材料文件", 409);
      const doc = await tx.providerDocument.create({
        data: {
          applicantId: application.applicantId,
          providerId: application.profileId,
          applicationId: application.id,
          type: input.type,
          storageKey,
          mimeType: input.mimeType,
          sizeBytes: input.buffer.byteLength,
          sha256,
          originalName: safeName,
          issuedAt: issuedAt ?? null,
          expiresAt: expiresAt ?? null,
          status: "SUBMITTED",
        },
      });
      if (input.type === "HEALTH_REPORT" && (input.setAsHealthReport || !application.healthReportMediaId)) {
        await tx.providerApplication.update({
          where: { id: application.id },
          data: {
            healthReportMediaId: doc.id,
            ...(issuedAt !== undefined ? { healthReportIssuedAt: issuedAt } : {}),
            ...(expiresAt !== undefined ? { healthReportExpiresAt: expiresAt } : {}),
          },
        });
      }
      await tx.dataMaintenanceJob.create({
        data: {
          kind: KIND,
          status: "SUCCEEDED",
          createdByAdminId: input.adminId,
          requestKey: jobKey,
          input: normalizedInput,
          preview: { type: input.type, originalName: safeName },
          result: { documentId: doc.id, sha256 },
        },
      });
      await recordAdminAction({
        adminId: input.adminId,
        action: "PROVIDER_DOCUMENT_SUPPLEMENTED",
        targetType: "PROVIDER_DOCUMENT",
        targetId: doc.id,
        detail: { applicationId: application.id, type: input.type, originalName: safeName, sha256, reason },
      }, tx);
      return { replayed: false, wroteDoc: true };
    });
    if (!result.wroteDoc) await unlink(fullPath).catch(() => undefined);
    return { ...(await getReviewApplication(input.applicationId)), replayed: result.replayed };
  } catch (error) {
    await unlink(fullPath).catch(() => undefined);
    throw error;
  }
}
