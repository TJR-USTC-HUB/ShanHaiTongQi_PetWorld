import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { hashAdminPassword } from "@/server/admin/auth";
import { readManagedFile, resolveManagedFileForRead } from "@/server/admin/managed-files";

/**
 * Real database + real filesystem integration tests for SUPER admin private
 * file reads. Fixtures live under an OS temp storage root and DB rows are
 * scoped to a unique id. No mocks of business tables, no framework cookies.
 */

const createdAdminIds: string[] = [];
const createdMediaIds: string[] = [];
const createdDocumentIds: string[] = [];
const createdPocketAssetIds: string[] = [];
const createdEvidenceIds: string[] = [];
const createdOrderIds: string[] = [];
const createdVisitIds: string[] = [];
const createdTaskIds: string[] = [];
const createdTwinIds: string[] = [];
const createdPetIds: string[] = [];
const createdUserIds: string[] = [];
let rootDir = "";
let outsideDir = "";
const originalStorageDir = process.env.STORAGE_LOCAL_DIR;

let superAdminId = "";
let reviewerAdminId = "";
let disabledSuperId = "";

const superAdmin = () => ({ id: superAdminId, username: `super-${superAdminId}`, displayName: "Super", role: "SUPER" as const, status: "ACTIVE" as const });
const reviewerAdmin = () => ({ id: reviewerAdminId, username: `reviewer-${reviewerAdminId}`, displayName: "Reviewer", role: "REVIEWER" as const, status: "ACTIVE" as const });
const disabledSuper = () => ({ id: disabledSuperId, username: `disabled-${disabledSuperId}`, displayName: "Gone", role: "SUPER" as const, status: "ACTIVE" as const });

// Minimal but valid PNG (1x1) and JPEG (SOI + minimal marker bytes) headers.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);

async function writeKey(rel: string, bytes: Buffer): Promise<string> {
  const abs = path.join(rootDir, rel);
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, bytes, { flag: "wx" });
  return rel;
}

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

beforeAll(async () => {
  rootDir = await mkdtemp(path.join(tmpdir(), "managed-files-"));
  outsideDir = await mkdtemp(path.join(tmpdir(), "managed-files-outside-"));
  process.env.STORAGE_LOCAL_DIR = rootDir;

  const scope = randomUUID();
  const superRow = await prisma.adminAccount.create({
    data: { username: `mf-super-${scope}`, passwordHash: hashAdminPassword(`pass-${scope}-xxxx`), displayName: "mf super", role: "SUPER", status: "ACTIVE" },
  });
  superAdminId = superRow.id;
  createdAdminIds.push(superRow.id);

  const reviewerRow = await prisma.adminAccount.create({
    data: { username: `mf-reviewer-${scope}`, passwordHash: hashAdminPassword(`pass-${scope}-yyyy`), displayName: "mf reviewer", role: "REVIEWER", status: "ACTIVE" },
  });
  reviewerAdminId = reviewerRow.id;
  createdAdminIds.push(reviewerRow.id);

  // A SUPER that later gets disabled; authority is derived from DB status.
  const disabledRow = await prisma.adminAccount.create({
    data: { username: `mf-disabled-${scope}`, passwordHash: hashAdminPassword(`pass-${scope}-zzzz`), displayName: "mf disabled", role: "SUPER", status: "DISABLED" },
  });
  disabledSuperId = disabledRow.id;
  createdAdminIds.push(disabledRow.id);
});

async function makeOwner(): Promise<{ userId: string; petId: string }> {
  const userId = randomUUID();
  const user = await prisma.user.create({ data: { id: userId, displayName: `owner-${userId}` } });
  createdUserIds.push(user.id);
  const pet = await prisma.pet.create({
    data: { id: randomUUID(), ownerId: user.id, slug: `slug-${userId}`, name: "Mimi", species: "cat", profile: {}, publicPrefs: {} },
  });
  createdPetIds.push(pet.id);
  return { userId: user.id, petId: pet.id };
}

async function makeMedia(ownerId: string, petId: string, key: string, mimeType: string, size: number): Promise<string> {
  const media = await prisma.media.create({
    data: { ownerId, petId, storageKey: key, mimeType, sizeBytes: size, visibility: "PRIVATE", exifSanitized: true },
  });
  createdMediaIds.push(media.id);
  return media.id;
}

async function makeDocument(applicantId: string, key: string, mimeType: string, size: number, originalName: string): Promise<string> {
  const doc = await prisma.providerDocument.create({
    data: {
      applicantId,
      type: "ID",
      storageKey: key,
      mimeType,
      sizeBytes: size,
      sha256: sha(Buffer.from(key)),
      originalName,
      status: "SUBMITTED",
    },
  });
  createdDocumentIds.push(doc.id);
  return doc.id;
}

async function makePocketAsset(petId: string, originalKey: string, previewKey: string, originalMime: string, size: number, originalBytes: Buffer): Promise<string> {
  const twin = await prisma.petPocketTwin.create({ data: { id: randomUUID(), petId } });
  createdTwinIds.push(twin.id);
  const asset = await prisma.petPocketAsset.create({
    data: {
      id: randomUUID(),
      twinId: twin.id,
      kind: "PHOTO",
      label: "pocket test",
      storageKey: originalKey,
      mimeType: originalMime,
      byteLength: size,
      sha256: sha(originalBytes),
      sourceType: "MANUAL",
      metadata: { previewStorageKey: previewKey, previewMimeType: "image/webp" },
    },
  });
  createdPocketAssetIds.push(asset.id);
  return asset.id;
}

async function makeEvidence(orderId: string, visitId: string, taskId: string, originalKey: string, previewKey: string, bytes: Buffer): Promise<string> {
  const ev = await prisma.evidenceV13.create({
    data: {
      orderId,
      visitId,
      taskId,
      uploaderId: createdUserIds[0],
      sourceState: "EVIDENCE",
      evidenceRole: "PRIMARY",
      originalObjectKey: originalKey,
      previewObjectKey: previewKey,
      sha256: sha(bytes),
      byteLength: bytes.byteLength,
    },
  });
  createdEvidenceIds.push(ev.id);
  return ev.id;
}

async function makeEvidenceScaffold(userId: string, petId: string): Promise<{ orderId: string; visitId: string; taskId: string }> {
  const order = await prisma.order.create({ data: { id: randomUUID(), source: "PLATFORM_MATCHED", ownerId: userId, petId } });
  createdOrderIds.push(order.id);
  const visit = await prisma.visitV13.create({ data: { id: randomUUID(), orderId: order.id } });
  createdVisitIds.push(visit.id);
  const task = await prisma.taskV13.create({
    data: {
      id: randomUUID(),
      orderId: order.id,
      visitId: visit.id,
      contractVersion: 1,
      code: "FEED",
      title: "feed",
      instruction: "feed",
      // Required JSON columns must be present with valid shapes.
      requiredEvidence: [],
      verificationQuestions: [],
    },
  });
  createdTaskIds.push(task.id);
  return { orderId: order.id, visitId: visit.id, taskId: task.id };
}

function assertInsideRoot(dir: string): void {
  const real = path.resolve(dir);
  const base = path.resolve(tmpdir());
  if (real === base || !real.startsWith(`${base}${path.sep}`)) {
    throw new Error(`refusing to clean unexpected path: ${real}`);
  }
  if (!path.basename(real).startsWith("managed-files")) {
    throw new Error(`refusing to clean non-test path: ${real}`);
  }
}

afterAll(async () => {
  process.env.STORAGE_LOCAL_DIR = originalStorageDir;
  try {
    if (createdEvidenceIds.length) await prisma.evidenceV13.deleteMany({ where: { id: { in: createdEvidenceIds } } });
    if (createdTaskIds.length) await prisma.taskV13.deleteMany({ where: { id: { in: createdTaskIds } } });
    if (createdVisitIds.length) await prisma.visitV13.deleteMany({ where: { id: { in: createdVisitIds } } });
    if (createdPocketAssetIds.length) await prisma.petPocketAsset.deleteMany({ where: { id: { in: createdPocketAssetIds } } });
    if (createdTwinIds.length) await prisma.petPocketTwin.deleteMany({ where: { id: { in: createdTwinIds } } });
    if (createdDocumentIds.length) await prisma.providerDocument.deleteMany({ where: { id: { in: createdDocumentIds } } });
    if (createdMediaIds.length) await prisma.media.deleteMany({ where: { id: { in: createdMediaIds } } });
    if (createdOrderIds.length) await prisma.order.deleteMany({ where: { id: { in: createdOrderIds } } });
    if (createdPetIds.length) await prisma.pet.deleteMany({ where: { id: { in: createdPetIds } } });
    if (createdUserIds.length) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    if (createdAdminIds.length) await prisma.adminAccount.deleteMany({ where: { id: { in: createdAdminIds } } });
  } catch {
    // best-effort cleanup
  }
  for (const dir of [rootDir, outsideDir]) {
    if (!dir) continue;
    assertInsideRoot(dir);
    try {
      const info = await lstat(dir);
      if (info.isDirectory()) await rm(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("readManagedFile - authorization", () => {
  it("rejects when no actor is supplied", async () => {
    await expect(readManagedFile(null, { resource: "media", id: "whatever" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects a REVIEWER who is not SUPER", async () => {
    const { userId, petId } = await makeOwner();
    const key = await writeKey(`media/${randomUUID()}.png`, PNG_BYTES);
    const mediaId = await makeMedia(userId, petId, key, "image/png", PNG_BYTES.byteLength);
    await expect(readManagedFile(reviewerAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects a disabled SUPER based on DB status, not the actor claim", async () => {
    const { userId, petId } = await makeOwner();
    const key = await writeKey(`media/${randomUUID()}.png`, PNG_BYTES);
    const mediaId = await makeMedia(userId, petId, key, "image/png", PNG_BYTES.byteLength);
    // Actor claims ACTIVE but the DB row is DISABLED.
    await expect(readManagedFile(disabledSuper(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("allows SUPER admin despite missing reviewer allowance", async () => {
    const { userId, petId } = await makeOwner();
    const key = await writeKey(`media/${randomUUID()}.png`, PNG_BYTES);
    const mediaId = await makeMedia(userId, petId, key, "image/png", PNG_BYTES.byteLength);
    const result = await readManagedFile(superAdmin(), { resource: "media", id: mediaId });
    expect(result.mimeType).toBe("image/png");
    expect(result.file.equals(PNG_BYTES)).toBe(true);
    expect(result.filename).toMatch(/^media-.*\.png$/);
  });
});

describe("readManagedFile - content", () => {
  it("serves evidence preview and original (WebP-sniffed) per variant", async () => {
    const { userId, petId } = await makeOwner();
    const { orderId, visitId, taskId } = await makeEvidenceScaffold(userId, petId);
    const webpHeader = Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP", "ascii");
    const originalBytes = Buffer.concat([webpHeader, Buffer.from("ORIGINAL-EVIDENCE-BYTES")]);
    const previewBytes = Buffer.concat([webpHeader, Buffer.from("PREVIEW-EVIDENCE-DISPLAY")]);
    const now = Date.now();
    const originalKey = await writeKey(`evidence/${now}-orig.webp`, originalBytes);
    const previewKey = await writeKey(`evidence/${now}-prev.webp`, previewBytes);
    const evidenceId = await makeEvidence(orderId, visitId, taskId, originalKey, previewKey, originalBytes);

    const defaultValue = await readManagedFile(superAdmin(), { resource: "evidences", id: evidenceId });
    expect(defaultValue.file.equals(previewBytes)).toBe(true);
    expect(defaultValue.mimeType).toBe("image/webp");

    const original = await readManagedFile(superAdmin(), { resource: "evidences", id: evidenceId, variant: "original" });
    expect(original.file.equals(originalBytes)).toBe(true);
    expect(original.mimeType).toBe("image/webp");
  });

  it("serves an evidence original that is PNG (not always WebP) with sniffed mime", async () => {
    const { userId, petId } = await makeOwner();
    const { orderId, visitId, taskId } = await makeEvidenceScaffold(userId, petId);
    const previewBytes = Buffer.from("preview-bytes");
    const now = Date.now();
    const originalKey = await writeKey(`evidence/${now}-orig.png`, PNG_BYTES);
    const previewKey = await writeKey(`evidence/${now}-prev.webp`, previewBytes);
    const evidenceId = await makeEvidence(orderId, visitId, taskId, originalKey, previewKey, PNG_BYTES);

    const original = await readManagedFile(superAdmin(), { resource: "evidences", id: evidenceId, variant: "original" });
    expect(original.mimeType).toBe("image/png");
    expect(original.file.equals(PNG_BYTES)).toBe(true);
    expect(original.filename).toMatch(/\.png$/);
  });

  it("pocket-assets preview metadata vs original storageKey", async () => {
    const { petId } = await makeOwner();
    const originalBytes = Buffer.concat([PNG_BYTES, Buffer.from("POCKET-ORIGINAL-EXTRA")]);
    const previewBytes = Buffer.concat([Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP", "ascii"), Buffer.from("POCKET-PREVIEW")]);
    const suffix = randomUUID();
    const originalKey = await writeKey(`pocket/${suffix}-orig.png`, originalBytes);
    const previewKey = await writeKey(`pocket/${suffix}-prev.webp`, previewBytes);
    const assetId = await makePocketAsset(petId, originalKey, previewKey, "image/png", originalBytes.byteLength, originalBytes);

    const defaultValue = await readManagedFile(superAdmin(), { resource: "pocket-assets", id: assetId });
    expect(defaultValue.file.equals(previewBytes)).toBe(true);
    expect(defaultValue.mimeType).toBe("image/webp");
    expect(defaultValue.filename).toMatch(/^pocket-assets-.*\.webp$/);

    const original = await readManagedFile(superAdmin(), { resource: "pocket-assets", id: assetId, variant: "original" });
    expect(original.file.equals(originalBytes)).toBe(true);
    expect(original.mimeType).toBe("image/png");
  });

  it("provider-documents keeps original bytes and passes generated filename", async () => {
    const applicantId = randomUUID();
    const bytes = Buffer.from("%PDF-1.7 DOCUMENT");
    const key = await writeKey(`docs/${randomUUID()}.pdf`, bytes);
    const docId = await makeDocument(applicantId, key, "application/pdf", bytes.byteLength, "../../etc/passwd");
    const result = await readManagedFile(superAdmin(), { resource: "provider-documents", id: docId });
    expect(result.file.equals(bytes)).toBe(true);
    expect(result.mimeType).toBe("application/pdf");
    // Generated filename never reflects attacker-controlled originalName.
    expect(result.filename.startsWith("provider-documents-")).toBe(true);
    expect(result.filename.includes("passwd")).toBe(false);
  });
});

describe("readManagedFile - filesystem safety", () => {
  it("returns NOT_FOUND for a missing file on disk", async () => {
    const { userId, petId } = await makeOwner();
    const missingKey = `media/missing-${randomUUID()}.png`;
    const mediaId = await makeMedia(userId, petId, missingKey, "image/png", 0);
    await expect(readManagedFile(superAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects path traversal in storageKey", async () => {
    const { userId, petId } = await makeOwner();
    const mediaId = await makeMedia(userId, petId, "../../etc/passwd", "image/png", 4);
    await expect(readManagedFile(superAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects absolute keys that escape the root", async () => {
    const { userId, petId } = await makeOwner();
    const outsidePath = path.join(outsideDir, "stolen.png");
    await writeFile(outsidePath, Buffer.from("SECRET"), { flag: "wx" });
    const mediaId = await makeMedia(userId, petId, outsidePath, "image/png", 6);
    await expect(readManagedFile(superAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects symlink that escapes the storage root", async () => {
    const { userId, petId } = await makeOwner();
    const outsideBytes = Buffer.from("OUTSIDE-SECRET");
    const outsideFile = path.join(outsideDir, `link-target-${randomUUID()}.png`);
    await writeFile(outsideFile, outsideBytes, { flag: "wx" });
    const linkKey = `media/link-${randomUUID()}.png`;
    const linkAbs = path.join(rootDir, linkKey);
    await mkdir(path.dirname(linkAbs), { recursive: true });
    try {
      await symlink(outsideFile, linkAbs, "file");
    } catch {
      return; // Windows without symlink privilege: skipping is acceptable.
    }
    const mediaId = await makeMedia(userId, petId, linkKey, "image/png", outsideBytes.byteLength);
    await expect(readManagedFile(superAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns PAYLOAD_TOO_LARGE (413) when the file exceeds 64MB before reading bytes", async () => {
    const { userId, petId } = await makeOwner();
    const size = 65 * 1024 * 1024;
    const key = `media/${randomUUID()}.mp4`;
    const abs = path.join(rootDir, key);
    await mkdir(path.dirname(abs), { recursive: true });
    const { open } = await import("node:fs/promises");
    const handle = await open(abs, "w");
    try {
      await handle.truncate(size);
    } finally {
      await handle.close();
    }
    const mediaId = await makeMedia(userId, petId, key, "video/mp4", size);
    await expect(readManagedFile(superAdmin(), { resource: "media", id: mediaId })).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE", httpStatus: 413 });
  });
});

describe("readManagedFile - mime handling", () => {
  it("serves unknown mime as application/octet-stream via generated .bin name", async () => {
    const { userId, petId } = await makeOwner();
    const bytes = Buffer.from("OPAQUE");
    const key = await writeKey(`media/${randomUUID()}.dat`, bytes);
    const mediaId = await makeMedia(userId, petId, key, "application/octet-stream", bytes.byteLength);
    const result = await readManagedFile(superAdmin(), { resource: "media", id: mediaId });
    expect(result.mimeType).toBe("application/octet-stream");
    expect(result.filename).toMatch(/\.bin$/);
    expect(result.file.equals(bytes)).toBe(true);
  });

  it("forces declared SVG/HTML to application/octet-stream, never raw unsafe mime", async () => {
    const { userId, petId } = await makeOwner();
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const key = await writeKey(`media/${randomUUID()}.svg`, svg);
    const mediaId = await makeMedia(userId, petId, key, "image/svg+xml", svg.byteLength);
    const result = await readManagedFile(superAdmin(), { resource: "media", id: mediaId });
    expect(result.mimeType).toBe("application/octet-stream");
    expect(result.filename).toMatch(/\.bin$/);
  });

  it("keeps a real PNG as image/png and a real JPEG as image/jpeg", async () => {
    const { userId, petId } = await makeOwner();
    const pngKey = await writeKey(`media/${randomUUID()}.png`, PNG_BYTES);
    const pngId = await makeMedia(userId, petId, pngKey, "image/png", PNG_BYTES.byteLength);
    const png = await readManagedFile(superAdmin(), { resource: "media", id: pngId });
    expect(png.mimeType).toBe("image/png");

    const jpegBytes = Buffer.concat([JPEG_BYTES, Buffer.from("JPEG-BODY")]);
    const jpegKey = await writeKey(`media/${randomUUID()}.jpg`, jpegBytes);
    const jpegId = await makeMedia(userId, petId, jpegKey, "image/jpeg", jpegBytes.byteLength);
    const jpeg = await readManagedFile(superAdmin(), { resource: "media", id: jpegId });
    expect(jpeg.mimeType).toBe("image/jpeg");
    expect(jpeg.file.equals(jpegBytes)).toBe(true);
  });
});

describe("resolveManagedFileForRead - download inline decision", () => {
  it("reports inline=false for non-whitelisted mime so route forces attachment", async () => {
    const { userId, petId } = await makeOwner();
    const html = Buffer.from("<html>no</html>");
    const key = await writeKey(`media/${randomUUID()}.html`, html);
    const mediaId = await makeMedia(userId, petId, key, "text/html", html.byteLength);
    const resolved = await resolveManagedFileForRead(superAdmin(), { resource: "media", id: mediaId });
    expect(resolved.mimeType).toBe("application/octet-stream");
    expect(resolved.inline).toBe(false);
    expect(resolved.size).toBe(html.byteLength);
  });

  it("reports inline=true for a whitelisted image", async () => {
    const { userId, petId } = await makeOwner();
    const key = await writeKey(`media/${randomUUID()}.png`, PNG_BYTES);
    const mediaId = await makeMedia(userId, petId, key, "image/png", PNG_BYTES.byteLength);
    const resolved = await resolveManagedFileForRead(superAdmin(), { resource: "media", id: mediaId });
    expect(resolved.inline).toBe(true);
  });
});
