import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { recordEvidence } from "@/server/orders/evidence";

const suffix = `evidence-${Date.now()}`;
let ownerId = "";
let petId = "";
let orderId = "";
let visitId = "";
let taskOneId = "";
let taskTwoId = "";

describe("evidence duplicate marker", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: suffix, phone: `${suffix}-owner` } });
    ownerId = owner.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "证据猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const order = await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS" } });
    orderId = order.id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId: ownerId } });
    visitId = visit.id;
    const [taskOne, taskTwo] = await Promise.all([
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "按方案喂食", requiredEvidence: [], verificationQuestions: [] } }),
      prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "water", title: "换水", instruction: "按方案换水", requiredEvidence: [], verificationQuestions: [] } }),
    ]);
    taskOneId = taskOne.id; taskTwoId = taskTwo.id;
  });

  it("keeps a repeated hash and marks it for review instead of rejecting it", async () => {
    const sha256 = "a".repeat(64);
    const first = await recordEvidence({ orderId, visitId, taskId: taskOneId, uploaderId: ownerId, idempotencyKey: `${suffix}-one`, sourceState: "CAPTURE_FLOW_BOUND", evidenceRole: "SINGLE", originalObjectKey: `${suffix}/one`, previewObjectKey: `${suffix}/one-preview`, sha256, byteLength: 10 });
    const retry = await recordEvidence({ orderId, visitId, taskId: taskOneId, uploaderId: ownerId, idempotencyKey: `${suffix}-one`, sourceState: "CAPTURE_FLOW_BOUND", evidenceRole: "SINGLE", originalObjectKey: `${suffix}/one`, previewObjectKey: `${suffix}/one-preview`, sha256, byteLength: 10 });
    const duplicate = await recordEvidence({ orderId, visitId, taskId: taskTwoId, uploaderId: ownerId, idempotencyKey: `${suffix}-two`, sourceState: "CAPTURE_FLOW_BOUND", evidenceRole: "SINGLE", originalObjectKey: `${suffix}/two`, previewObjectKey: `${suffix}/two-preview`, sha256, byteLength: 10 });
    expect(retry.id).toBe(first.id);
    expect(duplicate.id).not.toBe(first.id);
    expect(duplicate.duplicateFlag).toBe(true);
    expect(duplicate.duplicateOfId).toBe(first.id);
    expect(await prisma.issueV13.count({ where: { orderId, type: "DUPLICATE_MEDIA" } })).toBe(1);
  });
});

afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } });
  if (petId) await prisma.pet.delete({ where: { id: petId } });
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } });
});
