import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Prisma, ProviderStatus, type ProviderApplication } from "@prisma/client";
import { prisma } from "@/server/db";
import { recordAdminAction } from "./audit";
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
  if ((!demoAdmin && application.status !== ProviderStatus.pending) || application.version !== input.version) throw new AdminReviewError("CONFLICT", "申请状态或版本已变更，请刷新后重试", 409);
  const reason = input.reason?.trim() ?? "";
  if (!demoAdmin && input.action !== "APPROVE" && !reason) throw new AdminReviewError("INVALID_INPUT", "退回补充或不通过必须填写原因", 400);
  if (!demoAdmin && input.action === "APPROVE" && checklistKeys.some((key) => !input.checklist[key])) throw new AdminReviewError("INVALID_INPUT", "审核清单必须逐项确认", 400);
  const document = application.healthReportMediaId ? await prisma.providerDocument.findUnique({ where: { id: application.healthReportMediaId } }) : null;
  const missing = missingRequirements(application, document);
  const profile = application.profileId ? await prisma.providerProfile.findUnique({ where: { id: application.profileId } }) : null;
  const verified = missing.length === 0 && checklistKeys.every((key) => input.checklist[key]);
  // 路演演示（DEMO_MODE + 超级管理员）可强制通过：资料或清单未核实也放行，立即进入接单目录；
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
