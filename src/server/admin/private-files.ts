import { readFile } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/server/db";
import { OrderError } from "@/server/orders/state-machine";
import { recordAdminAction } from "./audit";

async function readPrivateFile(key: string) {
  const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
  const filePath = path.resolve(root, key);
  if (filePath === root || !filePath.startsWith(`${root}${path.sep}`)) throw new OrderError("NOT_FOUND", "文件不存在");
  try { return await readFile(filePath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new OrderError("NOT_FOUND", "文件不存在");
    throw error;
  }
}

function mediaIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export async function readAdminEvidencePreview(orderId: string, evidenceId: string, adminId: string) {
  const evidence = await prisma.evidenceV13.findFirst({ where: { id: evidenceId, orderId }, select: {
    id: true, taskId: true, previewObjectKey: true,
  } });
  if (!evidence) throw new OrderError("NOT_FOUND", "证据图片不存在");
  const file = await readPrivateFile(evidence.previewObjectKey);
  await recordAdminAction({ adminId, action: "ORDER_EVIDENCE_VIEW", targetType: "EvidenceV13", targetId: evidence.id,
    detail: { orderId, taskId: evidence.taskId, kind: "watermarked_preview" } });
  return { file, mimeType: "image/webp" };
}

export async function readAdminPetAvatar(orderId: string, adminId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: {
    ownerId: true, pet: { select: { id: true, avatarMediaId: true } },
  } });
  if (!order?.pet.avatarMediaId) throw new OrderError("NOT_FOUND", "宠物照片不存在");
  const media = await prisma.media.findUnique({ where: { id: order.pet.avatarMediaId } });
  if (!media || media.ownerId !== order.ownerId || media.petId !== order.pet.id || !media.mimeType.startsWith("image/")) {
    throw new OrderError("NOT_FOUND", "宠物照片不存在");
  }
  const file = await readPrivateFile(media.storageKey);
  await recordAdminAction({ adminId, action: "ORDER_PET_AVATAR_VIEW", targetType: "Media", targetId: media.id,
    detail: { orderId, petId: order.pet.id } });
  return { file, mimeType: media.mimeType };
}

export async function readAdminComplaintImage(complaintId: string, mediaId: string, adminId: string) {
  const complaint = await prisma.complaint.findUnique({ where: { id: complaintId }, select: {
    id: true, complainantUserId: true, respondentUserId: true, mediaIds: true,
    messages: { select: { mediaIds: true } },
  } });
  if (!complaint || ![...mediaIds(complaint.mediaIds), ...complaint.messages.flatMap((message) => mediaIds(message.mediaIds))].includes(mediaId)) {
    throw new OrderError("NOT_FOUND", "投诉图片不存在");
  }
  const media = await prisma.media.findUnique({ where: { id: mediaId } });
  if (!media || ![complaint.complainantUserId, complaint.respondentUserId].includes(media.ownerId) || !media.mimeType.startsWith("image/")) {
    throw new OrderError("NOT_FOUND", "投诉图片不存在");
  }
  const file = await readPrivateFile(media.storageKey);
  await recordAdminAction({ adminId, action: "COMPLAINT_IMAGE_VIEW", targetType: "Media", targetId: media.id,
    detail: { complaintId } });
  return { file, mimeType: media.mimeType };
}

export async function readAdminProviderDocument(applicationId: string, documentId: string, adminId: string) {
  const application = await prisma.providerApplication.findUnique({ where: { id: applicationId }, select: {
    applicantId: true, healthReportMediaId: true,
  } });
  if (!application) throw new OrderError("NOT_FOUND", "申请资料不存在");
  const document = await prisma.providerDocument.findUnique({ where: { id: documentId } });
  if (!document || document.applicantId !== application.applicantId ||
    (document.applicationId !== applicationId && document.id !== application.healthReportMediaId) ||
    !["application/pdf", "image/webp", "image/png", "image/jpeg"].includes(document.mimeType)) {
    throw new OrderError("NOT_FOUND", "申请资料不存在");
  }
  const file = await readPrivateFile(document.storageKey);
  await recordAdminAction({ adminId, action: "VIEW_PROVIDER_DOCUMENT", targetType: "PROVIDER_DOCUMENT", targetId: document.id,
    detail: { applicationId } });
  return { file, mimeType: document.mimeType };
}
