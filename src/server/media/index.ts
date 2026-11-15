import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/server/db";
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]); const MAX_BYTES = 8 * 1024 * 1024;
export async function storeImage(input: { buffer: Buffer; mimeType: string; ownerId: string; petId?: string }) {
  if (!ALLOWED.has(input.mimeType)) throw new Error("仅支持 JPG、PNG 或 WebP 图片"); if (input.buffer.byteLength > MAX_BYTES) throw new Error("图片不能超过 8MB");
  const sanitized = await sharp(input.buffer).rotate().webp().toBuffer(); const storageKey = `${new Date().toISOString().slice(0, 10)}/${randomBytes(24).toString("hex")}.webp`; const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
  await mkdir(path.join(root, path.dirname(storageKey)), { recursive: true }); await writeFile(path.join(root, storageKey), sanitized);
  return prisma.media.create({ data: { ownerId: input.ownerId, petId: input.petId, storageKey, mimeType: "image/webp", sizeBytes: sanitized.byteLength, exifSanitized: true } });
}
