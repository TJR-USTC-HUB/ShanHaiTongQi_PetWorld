import { createReadStream } from "node:fs";
import { open, realpath, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { AdminRole, AdminStatus } from "@prisma/client";
import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import type { AdminIdentity } from "./auth";
import { recordAdminAction } from "./audit";

export const MANAGED_FILE_RESOURCES = ["media", "provider-documents", "pocket-assets", "evidences"] as const;
export type ManagedFileResource = (typeof MANAGED_FILE_RESOURCES)[number];
export type ManagedFileVariant = "preview" | "original";

const MAX_BYTES = 64 * 1024 * 1024;
const UNKNOWN_MIME = "application/octet-stream";

// Only these types may be served inline; anything else is forced to a download.
const INLINE_MIME = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/wav",
  "audio/mpeg",
  "audio/mp4",
  "application/pdf",
]);

const RESOURCE_TARGET_TYPE: Record<ManagedFileResource, string> = {
  media: "Media",
  "provider-documents": "ProviderDocument",
  "pocket-assets": "PetPocketAsset",
  evidences: "EvidenceV13",
};

// Extension hint per mime so generated filenames look sane without trusting stored names.
const MIME_EXTENSION: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "application/pdf": "pdf",
};

export interface ManagedFileResult {
  file: Buffer;
  mimeType: string;
  filename: string;
}

export interface ManagedFileMeta {
  key: string;
  mimeType: string;
}

export function isManagedFileResource(value: string): value is ManagedFileResource {
  return (MANAGED_FILE_RESOURCES as readonly string[]).includes(value);
}

/** Only vetted types are safe to render inline; unknown types force a download. */
export function isInlineMime(mimeType: string): boolean {
  return INLINE_MIME.has(mimeType.toLowerCase());
}

/**
 * Normalize any stored/declared mime into what we will actually send. Anything
 * outside the inline whitelist (SVG, HTML, script, octet-stream, garbage) is
 * served as application/octet-stream so it can never execute in the browser.
 */
export function safeResponseMime(mimeType: string | null | undefined): string {
  if (typeof mimeType !== "string") return UNKNOWN_MIME;
  const normalized = mimeType.trim().toLowerCase();
  return INLINE_MIME.has(normalized) ? normalized : UNKNOWN_MIME;
}

function storageRoot(): string {
  return path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
}

/**
 * Resolve a stored key against the storage root and guarantee the final path
 * (after symlink resolution) lives strictly under the resolved real root.
 * Rejects traversal segments, absolute keys and any symlink/junction escape.
 */
async function safeResolveKey(key: string): Promise<string> {
  if (typeof key !== "string" || key.length === 0) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  // Reject NUL bytes and backslash-absolute or drive-letter absolute keys.
  if (key.includes("\u0000")) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  const normalized = key.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  for (const segment of normalized.split("/")) {
    if (segment === ".." || segment === ".") throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  }

  const root = storageRoot();
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  }

  const candidate = path.resolve(rootReal, normalized);
  if (candidate !== rootReal && !candidate.startsWith(`${rootReal}${path.sep}`)) {
    throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  }

  let resolved: string;
  try {
    resolved = await realpath(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
    throw error;
  }
  if (!resolved.startsWith(`${rootReal}${path.sep}`)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  return resolved;
}

/** Stat the resolved file and enforce the 64MB cap before reading any bytes. */
export async function openManagedFile(meta: Pick<ManagedFileMeta, "key">): Promise<{ filePath: string; size: number }> {
  const filePath = await safeResolveKey(meta.key);
  const info = await stat(filePath);
  if (!info.isFile()) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  if (info.size > MAX_BYTES) throw new V5ApiError("PAYLOAD_TOO_LARGE", "文件超过 64MB，无法预览或下载", 413);
  return { filePath, size: info.size };
}

/**
 * Read only the first bytes needed to sniff a magic number. This never reads
 * more than 16 bytes regardless of file size, so it is safe on huge uploads.
 */
async function sniffMagic(filePath: string, size: number): Promise<string | null> {
  if (size === 0) return null;
  const length = Math.min(16, size);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    if (bytesRead < 4) return null;
    return magicToMime(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function magicToMime(bytes: Buffer): string | null {
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return "image/png";
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // WebP: "RIFF" .... "WEBP"
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/**
 * Decide the final response mime for an original/variant payload. Trust the
 * stored mime only when it is inline-safe AND agrees with the magic bytes we
 * sniff (for images); otherwise fall back to sniffed image type, a safe
 * extension hint, or application/octet-stream.
 */
async function detectResponseMime(filePath: string, size: number, declared: string | null | undefined): Promise<string> {
  const sniffed = await sniffMagic(filePath, size);
  const declaredSafe = safeResponseMime(declared);
  if (sniffed) {
    // Sniffed image magic always wins so a mismatched declaration cannot smuggle an unsafe type.
    return sniffed;
  }
  // Non-image (or unrecognized) bytes: only keep the declared type if it is a
  // non-image inline type we know is safe and self-consistent.
  if (declaredSafe !== UNKNOWN_MIME && !declaredSafe.startsWith("image/")) return declaredSafe;
  // An image/* declaration with no matching magic bytes is untrusted.
  return UNKNOWN_MIME;
}

function sanitizeFilename(base: string, extension: string): string {
  const ascii = base.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  const stem = ascii.length > 0 && !/^\.+$/.test(ascii) ? ascii.slice(0, 80) : "file";
  const ext = extension.replace(/[^a-z0-9]/gi, "");
  return ext ? `${stem}.${ext}` : stem;
}

function makeFilename(resource: ManagedFileResource, id: string, mimeType: string): string {
  const extension = MIME_EXTENSION[mimeType.toLowerCase()] ?? "bin";
  return sanitizeFilename(`${resource}-${id}`, extension);
}

interface ResolvedMeta {
  key: string;
  declaredMime: string | null;
}

/**
 * Re-verify that the actor still maps to an ACTIVE SUPER admin by DB id, using
 * only the forwarded identity (no request cookies in the service layer).
 */
async function assertActiveSuper(actor: AdminIdentity | null): Promise<string> {
  if (!actor) throw new V5ApiError("UNAUTHORIZED", "请先登录人工后台", 401);
  const fresh = await prisma.adminAccount.findUnique({
    where: { id: actor.id },
    select: { id: true, role: true, status: true },
  });
  if (!fresh || fresh.status !== AdminStatus.ACTIVE || fresh.role !== AdminRole.SUPER) {
    throw new V5ApiError("FORBIDDEN", "当前管理员无此权限", 403);
  }
  return fresh.id;
}

async function resolveResource(resource: ManagedFileResource, id: string, variant: ManagedFileVariant): Promise<ResolvedMeta> {
  switch (resource) {
    case "media": {
      const media = await prisma.media.findUnique({ where: { id }, select: { storageKey: true, mimeType: true } });
      if (!media) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
      return { key: media.storageKey, declaredMime: media.mimeType };
    }
    case "provider-documents": {
      const document = await prisma.providerDocument.findUnique({ where: { id }, select: { storageKey: true, mimeType: true } });
      if (!document) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
      return { key: document.storageKey, declaredMime: document.mimeType };
    }
    case "pocket-assets": {
      const asset = await prisma.petPocketAsset.findUnique({
        where: { id },
        select: { storageKey: true, mimeType: true, metadata: true },
      });
      if (!asset) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
      if (variant === "original") return { key: asset.storageKey, declaredMime: asset.mimeType };
      // Default serves the metadata-free display preview when one was produced.
      const metadata = asset.metadata;
      if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
        const record = metadata as Record<string, unknown>;
        const previewKey = record.previewStorageKey;
        const previewMime = record.previewMimeType;
        if (typeof previewKey === "string" && previewKey.length > 0) {
          return {
            key: previewKey,
            declaredMime: typeof previewMime === "string" && previewMime.length > 0 ? previewMime : asset.mimeType,
          };
        }
      }
      return { key: asset.storageKey, declaredMime: asset.mimeType };
    }
    case "evidences": {
      const evidence = await prisma.evidenceV13.findUnique({
        where: { id },
        select: { originalObjectKey: true, previewObjectKey: true },
      });
      if (!evidence) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
      // Evidence original may be WebP, JPEG or PNG; mime is sniffed from bytes later.
      if (variant === "original") return { key: evidence.originalObjectKey, declaredMime: null };
      return { key: evidence.previewObjectKey, declaredMime: null };
    }
    default:
      throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  }
}

/**
 * SUPER-only administrative read of a private managed file. Authority is
 * re-read from the DB by actor id (never from request cookies) so a disabled
 * admin loses access immediately. Every successful read is recorded (never
 * the path or raw private JSON).
 */
export async function readManagedFile(
  actor: AdminIdentity | null,
  input: { resource: string; id: string; variant?: ManagedFileVariant },
): Promise<ManagedFileResult> {
  const adminId = await assertActiveSuper(actor);
  if (!isManagedFileResource(input.resource)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  const resource = input.resource;
  if (typeof input.id !== "string" || input.id.length === 0) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  const variant: ManagedFileVariant = input.variant === "original" ? "original" : "preview";

  const meta = await resolveResource(resource, input.id, variant);
  const { filePath, size } = await openManagedFile(meta);
  const mimeType = await detectResponseMime(filePath, size, meta.declaredMime);
  const file = await readFile(filePath);

  const filename = makeFilename(resource, input.id, mimeType);
  await recordAdminAction({
    adminId,
    action: "MANAGED_FILE_READ",
    targetType: RESOURCE_TARGET_TYPE[resource],
    targetId: input.id,
    detail: { resource, variant, bytes: file.byteLength, mimeType },
  });
  return { file, mimeType, filename };
}

/** Stream a file for ranged responses (video/audio) without buffering it all. */
export function managedFileStream(filePath: string): NodeJS.ReadableStream {
  return createReadStream(filePath);
}

/** Resolve metadata for a managed file without auditing (used by range helper). */
export async function resolveManagedFile(meta: ManagedFileMeta): Promise<{ filePath: string; size: number }> {
  return openManagedFile(meta);
}

export interface ManagedFileResolved {
  resource: ManagedFileResource;
  id: string;
  variant: ManagedFileVariant;
  mimeType: string;
  filePath: string;
  size: number;
  filename: string;
  adminId: string;
  inline: boolean;
}

/**
 * Resolve resource metadata for the range/HEAD path. Authority is re-read from
 * the DB by actor id; success is audited separately via auditManagedFileRead so
 * a HEAD probe can skip the byte-count audit.
 */
export async function resolveManagedFileForRead(
  actor: AdminIdentity | null,
  input: { resource: string; id: string; variant?: ManagedFileVariant },
): Promise<ManagedFileResolved> {
  const adminId = await assertActiveSuper(actor);
  if (!isManagedFileResource(input.resource)) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  const resource = input.resource;
  if (typeof input.id !== "string" || input.id.length === 0) throw new V5ApiError("NOT_FOUND", "文件不存在", 404);
  const variant: ManagedFileVariant = input.variant === "original" ? "original" : "preview";
  const meta = await resolveResource(resource, input.id, variant);
  const { filePath, size } = await openManagedFile(meta);
  const mimeType = await detectResponseMime(filePath, size, meta.declaredMime);
  return {
    resource,
    id: input.id,
    variant,
    mimeType,
    filePath,
    size,
    filename: makeFilename(resource, input.id, mimeType),
    adminId,
    inline: isInlineMime(mimeType),
  };
}

export async function auditManagedFileRead(input: {
  adminId: string;
  resource: ManagedFileResource;
  id: string;
  variant: ManagedFileVariant;
  bytes: number;
  mimeType: string;
}): Promise<void> {
  await recordAdminAction({
    adminId: input.adminId,
    action: "MANAGED_FILE_READ",
    targetType: RESOURCE_TARGET_TYPE[input.resource],
    targetId: input.id,
    detail: { resource: input.resource, variant: input.variant, bytes: input.bytes, mimeType: input.mimeType },
  });
}
