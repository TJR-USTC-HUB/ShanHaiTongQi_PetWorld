import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { storeImage } from "@/server/media";
import { setPetAvatar } from "@/server/pets/avatar";

const userIds: string[] = [];
const mediaIds: string[] = [];
const tempRoots: string[] = [];
const originalStorageDir = process.env.STORAGE_LOCAL_DIR;

async function user(name: string) {
  const created = await prisma.user.create({ data: { displayName: name } });
  userIds.push(created.id);
  return created;
}

async function pet(ownerId: string, name: string) {
  return prisma.pet.create({ data: { ownerId, slug: `avatar-${randomUUID()}`, name, species: "猫", profile: {}, publicPrefs: {} } });
}

async function media(ownerId: string, petId: string, mimeType = "image/webp") {
  const created = await prisma.media.create({ data: { ownerId, petId, storageKey: `avatar-test/${randomUUID()}.webp`, mimeType, sizeBytes: 4, exifSanitized: true } });
  mediaIds.push(created.id);
  return created;
}

afterEach(async () => {
  if (mediaIds.length) await prisma.media.deleteMany({ where: { id: { in: mediaIds.splice(0) } } });
  if (userIds.length) await prisma.user.deleteMany({ where: { id: { in: userIds.splice(0) } } });
  if (originalStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
  else process.env.STORAGE_LOCAL_DIR = originalStorageDir;
  const allowedRoot = path.resolve(tmpdir()) + path.sep;
  for (const root of tempRoots.splice(0)) {
    if (!path.resolve(root).startsWith(allowedRoot)) throw new Error("测试目录不在系统临时目录");
    await rm(root, { recursive: true, force: true });
  }
});

describe("pet avatar", () => {
  it("accepts only an image uploaded for this owner and pet, and repeats safely", async () => {
    const owner = await user("头像主人");
    const other = await user("其他主人");
    const firstPet = await pet(owner.id, "奶糖");
    const secondPet = await pet(owner.id, "团子");
    const firstPhoto = await media(owner.id, firstPet.id);
    const wrongPetPhoto = await media(owner.id, secondPet.id);
    const textFile = await media(owner.id, firstPet.id, "text/plain");

    const first = await setPetAvatar(owner.id, firstPet.id, firstPhoto.id);
    expect(first.avatarMediaId).toBe(firstPhoto.id);
    const repeated = await setPetAvatar(owner.id, firstPet.id, firstPhoto.id);
    expect(repeated.updatedAt).toEqual(first.updatedAt);
    await expect(setPetAvatar(owner.id, firstPet.id, wrongPetPhoto.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setPetAvatar(owner.id, firstPet.id, textFile.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(setPetAvatar(other.id, firstPet.id, firstPhoto.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await prisma.pet.findUniqueOrThrow({ where: { id: firstPet.id } })).avatarMediaId).toBe(firstPhoto.id);
  });

  it("stores uploaded PNG bytes as the declared WebP format", async () => {
    const owner = await user("照片格式主人");
    const savedPet = await pet(owner.id, "奶糖");
    const root = await mkdtemp(path.join(tmpdir(), "petworld-avatar-test-"));
    tempRoots.push(root);
    process.env.STORAGE_LOCAL_DIR = root;
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ef714f" } }).png().toBuffer();
    const saved = await storeImage({ buffer: png, mimeType: "image/png", ownerId: owner.id, petId: savedPet.id });
    mediaIds.push(saved.id);
    const bytes = await readFile(path.join(root, saved.storageKey));
    expect(saved.mimeType).toBe("image/webp");
    expect((await sharp(bytes).metadata()).format).toBe("webp");
    expect((await setPetAvatar(owner.id, savedPet.id, saved.id)).avatarMediaId).toBe(saved.id);
  });
});
