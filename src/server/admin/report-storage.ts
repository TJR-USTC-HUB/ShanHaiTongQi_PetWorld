import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";

const MAX_BYTES = 10 * 1024 * 1024;
function root() { return path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads"); }

export class ProviderReportError extends Error {
  constructor(public readonly code: "INVALID_INPUT" | "NOT_FOUND", message: string, public readonly status: number) { super(message); }
}

export type ProviderDocumentType = "HEALTH_REPORT" | "EXPERIENCE_PROOF" | "OTHER";

export async function saveProviderReport(input: {
  applicantId: string;
  file: File;
  type?: ProviderDocumentType;
}) {
  const type: ProviderDocumentType = input.type ?? "HEALTH_REPORT";
  const label = type === "HEALTH_REPORT" ? "体检报告" : type === "EXPERIENCE_PROOF" ? "经验材料" : "申请材料";
  if (input.file.size < 1 || input.file.size > MAX_BYTES) throw new ProviderReportError("INVALID_INPUT", `${label}必须是非空文件且不超过 10MB`, 400);
  const raw = Buffer.from(await input.file.arrayBuffer());
  let buffer: Buffer;
  let mimeType: string;
  let extension: string;
  if (raw.subarray(0, 5).toString("ascii") === "%PDF-") {
    buffer = raw; mimeType = "application/pdf"; extension = "pdf";
  } else {
    try {
      const image = sharp(raw, { failOn: "error" });
      const metadata = await image.metadata();
      if (!["jpeg", "png"].includes(metadata.format ?? "")) throw new Error("INVALID_IMAGE_FORMAT");
      buffer = await image.rotate().webp({ quality: 88 }).toBuffer();
      mimeType = "image/webp"; extension = "webp";
    } catch { throw new ProviderReportError("INVALID_INPUT", `${label}仅支持 JPG、PNG 或 PDF`, 400); }
  }
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const previous = await prisma.providerDocument.findUnique({
    where: { applicantId_sha256: { applicantId: input.applicantId, sha256 } },
  });
  if (previous) return { documentId: previous.id, mimeType: previous.mimeType, sizeBytes: previous.sizeBytes, type: previous.type };
  const key = `provider-documents/${new Date().toISOString().slice(0, 10)}/${randomBytes(24).toString("hex")}.${extension}`;
  const filePath = path.join(root(), key);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, buffer, { flag: "wx" });
  try {
    const saved = await prisma.providerDocument.create({ data: {
      applicantId: input.applicantId, applicationId: null, type,
      storageKey: key, mimeType, sizeBytes: buffer.length, sha256,
      originalName: path.basename(input.file.name).slice(0, 180),
    } });
    return { documentId: saved.id, mimeType: saved.mimeType, sizeBytes: saved.sizeBytes, type: saved.type };
  } catch (error) {
    await unlink(filePath).catch(() => undefined);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await prisma.providerDocument.findUnique({ where: { applicantId_sha256: { applicantId: input.applicantId, sha256 } } });
      if (raced) return { documentId: raced.id, mimeType: raced.mimeType, sizeBytes: raced.sizeBytes, type: raced.type };
    }
    throw error;
  }
}

export async function readProviderReport(applicationId: string) {
  const application = await prisma.providerApplication.findUnique({ where: { id: applicationId } });
  if (!application?.healthReportMediaId) throw new ProviderReportError("NOT_FOUND", "体检报告不存在", 404);
  const document = await prisma.providerDocument.findUnique({ where: { id: application.healthReportMediaId } });
  if (!document || document.applicantId !== application.applicantId || !/^provider-documents\/[0-9-]+\/[a-f0-9]+\.(pdf|webp)$/.test(document.storageKey)) {
    throw new ProviderReportError("NOT_FOUND", "体检报告不存在", 404);
  }
  const file = await readFile(path.join(root(), document.storageKey));
  return { document, file };
}
