import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { assertNoIdentityOverride, assertOwner, V5ApiError } from "@/lib/auth/guard";
import { runIdempotent } from "@/server/idempotency";
import { jsonRecord } from "@/server/pet-profile";
import { prepareUpload } from "./storage";

export const POCKET_PRESET_SCENES = [
  { url: "/mobile-v2/assets/avatar-desk-idle.jpg", label: "书桌午后" },
  { url: "/mobile-v2/assets/cat-keepsake-window.jpg", label: "星海窗台" },
  { url: "/mobile-v2/assets/avatar-postcard-box.jpg", label: "手账庭院" },
  { url: "/mobile-v2/assets/demo-nainiu/nainiu-pocket-idle.jpg", label: "奶牛书桌" },
];
export const sceneAssetUrl = (petId: string, assetId: string) => `/api/pets/${encodeURIComponent(petId)}/pocket/assets/${encodeURIComponent(assetId)}`;

/** Accept local image paths, but never network paths or another pet's private proxy. */
export async function validateSceneUrl(db: Prisma.TransactionClient, petId: string, url: string) {
  let decoded: string;
  try { decoded = decodeURIComponent(url); } catch { throw new V5ApiError("INVALID_INPUT", "场景地址无效", 400); }
  if (!decoded.startsWith("/") || decoded.startsWith("//") || /[\\\s\u0000-\u001f?#]/.test(decoded) || decoded.split("/").some((part) => part === "." || part === "..")) {
    throw new V5ApiError("INVALID_INPUT", "请选择本地场景图片", 400);
  }
  if (decoded.startsWith("/api/")) {
    const assets = await db.petPocketAsset.findMany({ where: { twin: { petId }, kind: "STAGE_SCENE" }, select: { id: true } });
    if (!assets.some((asset) => sceneAssetUrl(petId, asset.id) === url)) throw new V5ApiError("FORBIDDEN", "场景不属于当前宠物", 403);
  } else if (!/\.(?:jpe?g|png|webp)$/i.test(decoded)) throw new V5ApiError("INVALID_INPUT", "请选择 JPG、PNG 或 WebP 场景", 400);
  return url;
}

export async function changePocketScene(request: Request, petId: string, userId: string, key: string) {
  await assertOwner(petId, userId);
  let body: { presetUrl?: string; label?: string; sha256?: string; mimeType?: string };
  let bytes: Buffer | undefined;
  if (request.headers.get("content-type")?.includes("multipart/form-data")) {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > 5 * 1024 * 1024 + 65536) throw new V5ApiError("FILE_TOO_LARGE", "场景图片不能超过 5MB", 413);
    let form: FormData;
    try { form = await request.formData(); } catch { throw new V5ApiError("INVALID_INPUT", "上传表单格式无效", 400); }
    if ([...form.keys()].some((name) => !["file", "image", "label"].includes(name))) throw new V5ApiError("INVALID_INPUT", "上传内容含不支持的字段", 400);
    const file = form.get("file") ?? form.get("image");
    if (!(file instanceof File)) throw new V5ApiError("INVALID_INPUT", "请选择场景图片", 400);
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new V5ApiError("UNSUPPORTED_MEDIA", "场景支持 JPG、PNG、WebP 图片", 400);
    if (!file.size || file.size > 5 * 1024 * 1024) throw new V5ApiError("FILE_TOO_LARGE", "场景图片不能超过 5MB", 413);
    bytes = Buffer.from(await file.arrayBuffer());
    body = { label: z.string().trim().min(1).max(80).parse(form.get("label") ?? "自定义场景"), sha256: createHash("sha256").update(bytes).digest("hex"), mimeType: file.type };
  } else {
    const input: unknown = await request.json();
    assertNoIdentityOverride(input);
    body = z.object({ presetUrl: z.string().trim().max(2048), label: z.string().trim().max(80).optional() }).strict().parse(input);
  }
  const result = await runIdempotent({ userId, key, route: `pocket:${petId}:scene`, body, handler: async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pet-profile:${petId}`}))`;
    const pet = await tx.pet.findUnique({ where: { id: petId } });
    if (!pet || pet.ownerId !== userId) throw new V5ApiError("PET_FORBIDDEN", "无权访问该宠物档案", 403);
    let activeSceneUrl: string | null = body.presetUrl || null;
    let activeSceneLabel: string | null = null;
    if (bytes) {
      activeSceneLabel = body.label || "自定义场景";
      const prepared = await prepareUpload(bytes, body.mimeType!);
      const twin = await tx.petPocketTwin.upsert({ where: { petId }, create: { petId }, update: {} });
      const asset = await tx.petPocketAsset.create({ data: { ...prepared, twinId: twin.id, kind: "STAGE_SCENE", label: activeSceneLabel, sourceType: "OWNER_UPLOAD" } });
      activeSceneUrl = sceneAssetUrl(petId, asset.id);
    } else if (activeSceneUrl) {
      await validateSceneUrl(tx, petId, activeSceneUrl);
      activeSceneLabel = body.label || POCKET_PRESET_SCENES.find((scene) => scene.url === activeSceneUrl)?.label || "自定义场景";
    }
    await tx.pet.update({ where: { id: petId }, data: { publicPrefs: { ...jsonRecord(pet.publicPrefs), pocketSceneUrl: activeSceneUrl, pocketSceneLabel: activeSceneLabel } as Prisma.InputJsonValue } });
    return { statusCode: 200, responseBody: { activeSceneUrl, activeSceneLabel, presetScenes: POCKET_PRESET_SCENES } };
  } });
  return result.responseBody;
}
