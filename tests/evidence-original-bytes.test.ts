import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { checkInVisit, issueCaptureToken, submitTaskEvidence } from "@/server/orders/fulfillment";

const suffix = `evidence-raw-${Date.now()}-${Math.random().toString(16).slice(2)}`;
const storageRoot = () => path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
let ownerId = "";
let testRoot = "";
const previousStorage = process.env.STORAGE_LOCAL_DIR;
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";
let visitId = "";
let taskId = "";

/** Build a JPEG that carries EXIF metadata so we can prove it is stripped from the preview. */
async function imageWithExif(): Promise<Buffer> {
  return sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 200, g: 180, b: 120 } } })
    .jpeg()
    .withExif({ IFD0: { ImageDescription: "raw-bytes-test", Make: "TestCam" } })
    .toBuffer();
}

describe("evidence original bytes preserved end-to-end", () => {
  beforeAll(async () => {
    testRoot = await mkdtemp(path.join(tmpdir(), "evidence-original-"));
    process.env.STORAGE_LOCAL_DIR = testRoot;
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "原图猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } });
    providerId = provider.id;
    const order = await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId } });
    visitId = visit.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] } });
    taskId = task.id;
    await prisma.careContractV13.create({ data: { orderId, version: 1, content: { tasks: [{ code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [] }] }, requiredEvidence: ["BEFORE", "AFTER"], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
  });

  it("persists raw upload bytes, matching sha256 and byteLength, and strips EXIF from the webp preview", async () => {
    const raw = await imageWithExif();
    const expectedHash = createHash("sha256").update(raw).digest("hex");
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    const result = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: raw, mimeType: "image/jpeg", evidenceRole: "BEFORE", captureToken: token.token, idempotencyKey: `${suffix}-before` });

    const evidence = await prisma.evidenceV13.findUniqueOrThrow({ where: { id: result.evidence.id } });
    expect(evidence.sha256).toBe(expectedHash);
    expect(evidence.byteLength).toBe(raw.byteLength);

    const root = storageRoot();
    const onDisk = await readFile(path.join(root, evidence.originalObjectKey));
    expect(onDisk.byteLength).toBe(raw.byteLength);
    expect(createHash("sha256").update(onDisk).digest("hex")).toBe(expectedHash);
    expect(onDisk.equals(raw)).toBe(true);

    const preview = await readFile(path.join(root, evidence.previewObjectKey));
    expect(preview.byteLength).toBeGreaterThan(0);
    const previewMeta = await sharp(preview).metadata();
    expect(previewMeta.format).toBe("webp");
    expect(previewMeta.exif).toBeUndefined();
    expect(preview.equals(raw)).toBe(false);

    const rawMeta = await sharp(raw).metadata();
    expect(rawMeta.exif).toBeDefined();
  });
});

afterAll(async () => {
  if (previousStorage === undefined) delete process.env.STORAGE_LOCAL_DIR;
  else process.env.STORAGE_LOCAL_DIR = previousStorage;
  if (testRoot) await rm(testRoot, { recursive: true, force: true });
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
  if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
});
