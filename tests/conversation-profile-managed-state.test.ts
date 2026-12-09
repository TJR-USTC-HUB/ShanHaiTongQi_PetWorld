import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createLlmAdapter } from "@/server/ai/llm";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";

/**
 * Real PostgreSQL integration coverage for admin ManagedRecordState archive of
 * PETS interacting with proposePetProfileUpdate / confirmPetProfileUpdate.
 *
 * Asserts that:
 *  - an archived or disabled pet rejects proposal with FORBIDDEN,
 *  - a pet archived after the proposal (before confirmation) blocks the confirm
 *    and leaves the profile unchanged (no partial write),
 *  - the normal propose -> confirm flow still works end to end.
 *
 * Isolation: every fixture carries a unique scope tag; cleanup deletes only
 * ids created by this file. Uses the real TEST_DATABASE_URL via @/server/db.
 */

const scope = `profile-managed-${randomUUID()}`;

const created: {
  userIds: string[];
  petIds: string[];
  sessionIds: string[];
  states: Array<{ resource: string; recordId: string }>;
} = { userIds: [], petIds: [], sessionIds: [], states: [] };

let ownerId = "";
let otherOwnerId = "";
let activePetId = "";
let archivedPetId = "";
let disabledPetId = "";
let racePetId = "";

const service = new PrismaConversationDomainServices(prisma);
const fakeAdapter = () => createLlmAdapter({ env: { AI_MODE: "fake" } });

async function makeUser(tag: string): Promise<string> {
  const user = await prisma.user.create({ data: { displayName: `${scope}-${tag}`, role: "USER" } });
  created.userIds.push(user.id);
  return user.id;
}

async function makePet(owner: string, name: string): Promise<string> {
  const pet = await prisma.pet.create({
    data: {
      ownerId: owner,
      slug: `${scope}-${randomUUID()}`,
      name,
      species: "猫",
      birthApprox: "2022",
      profile: { diet: "原来吃鸡肉粮", address: "朝阳区某小区 2 号楼", phone: "13800000000" },
      publicPrefs: { isPublic: false },
    },
  });
  created.petIds.push(pet.id);
  return pet.id;
}

async function setPetState(pet: string, input: { archivedAt?: Date | null; disabledAt?: Date | null }) {
  await prisma.managedRecordState.upsert({
    where: { resource_recordId: { resource: "pets", recordId: pet } },
    create: {
      resource: "pets",
      recordId: pet,
      reason: "宠物档案修改门禁集成测试",
      changedByAdminId: "test",
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
    },
    update: {
      archivedAt: input.archivedAt ?? null,
      disabledAt: input.disabledAt ?? null,
      revision: { increment: 1 },
    },
  });
  if (!created.states.some((s) => s.resource === "pets" && s.recordId === pet)) {
    created.states.push({ resource: "pets", recordId: pet });
  }
}

beforeAll(async () => {
  ownerId = await makeUser("owner");
  otherOwnerId = await makeUser("other");
  activePetId = await makePet(ownerId, "活动猫");
  archivedPetId = await makePet(ownerId, "归档猫");
  disabledPetId = await makePet(ownerId, "禁用猫");
  racePetId = await makePet(ownerId, "竞态猫");
});

afterAll(async () => {
  try {
    if (created.states.length > 0) {
      for (const s of created.states) {
        await prisma.managedRecordState.deleteMany({ where: { resource: s.resource, recordId: s.recordId } });
      }
    }
    if (created.sessionIds.length > 0) {
      await prisma.agentMessage.deleteMany({ where: { sessionId: { in: created.sessionIds } } });
      await prisma.agentSession.deleteMany({ where: { id: { in: created.sessionIds } } });
    }
    if (created.petIds.length > 0) {
      await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
    }
  } catch {
    // best-effort cleanup must not hide an assertion failure
  }
});

describe("宠物档案修改受托管状态门禁", () => {
  it("归档的宠物被拒绝提议，且档案不改动", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    await setPetState(archivedPetId, { archivedAt: new Date() });

    await expect(
      service.proposePetProfileUpdate(
        { conversationId: conversation.conversationId, petId: archivedPetId, messageId: `archived-${randomUUID()}`, message: "饮食改为每天 40 克猫粮" },
        ownerId,
        fakeAdapter(),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const stored = await prisma.pet.findUniqueOrThrow({ where: { id: archivedPetId } });
    expect(stored.profile).toMatchObject({ diet: "原来吃鸡肉粮" });
  });

  it("禁用的宠物被拒绝提议，且档案不改动", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    await setPetState(disabledPetId, { disabledAt: new Date() });

    await expect(
      service.proposePetProfileUpdate(
        { conversationId: conversation.conversationId, petId: disabledPetId, messageId: `disabled-${randomUUID()}`, message: "饮食改为每天 40 克猫粮" },
        ownerId,
        fakeAdapter(),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const stored = await prisma.pet.findUniqueOrThrow({ where: { id: disabledPetId } });
    expect(stored.profile).toMatchObject({ diet: "原来吃鸡肉粮" });
  });

  it("提议后、确认前宠物被归档：确认被拒绝且档案保持不变", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    const messageId = `race-${randomUUID()}`;

    const proposal = await service.proposePetProfileUpdate(
      { conversationId: conversation.conversationId, petId: racePetId, messageId, message: "饮食改为每天 40 克猫粮" },
      ownerId,
      fakeAdapter(),
    );
    expect(proposal.draft).toMatchObject({ petId: racePetId, revision: 1, changes: { diet: "每天 40 克猫粮" } });

    // Admin archives the pet between proposal and confirmation.
    await setPetState(racePetId, { archivedAt: new Date() });

    await expect(
      service.confirmPetProfileUpdate({ conversationId: conversation.conversationId, draftId: messageId, revision: 1 }, ownerId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // The guarded update must not have partially written before the gate.
    const stored = await prisma.pet.findUniqueOrThrow({ where: { id: racePetId } });
    expect(stored.profile).toMatchObject({ diet: "原来吃鸡肉粮", address: "朝阳区某小区 2 号楼", phone: "13800000000" });
  });

  it("正常的提议与确认流程仍然可用且幂等", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    const messageId = `ok-${randomUUID()}`;

    const proposal = await service.proposePetProfileUpdate(
      { conversationId: conversation.conversationId, petId: activePetId, messageId, message: "饮食改为每天 40 克猫粮" },
      ownerId,
      fakeAdapter(),
    );
    expect(proposal.draft).toMatchObject({ petId: activePetId, revision: 1, changes: { diet: "每天 40 克猫粮" }, mode: "fake" });

    // Re-proposing with the same message id replays the stored draft.
    const replay = await service.proposePetProfileUpdate(
      { conversationId: conversation.conversationId, petId: activePetId, messageId, message: "饮食改为每天 40 克猫粮" },
      ownerId,
      fakeAdapter(),
    );
    expect(replay).toEqual(proposal);

    // Other owner cannot confirm and is rejected with FORBIDDEN.
    await expect(
      service.confirmPetProfileUpdate({ conversationId: conversation.conversationId, draftId: messageId, revision: 1 }, otherOwnerId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const confirmed = await service.confirmPetProfileUpdate(
      { conversationId: conversation.conversationId, draftId: messageId, revision: 1 },
      ownerId,
    );
    expect(confirmed).toMatchObject({ petId: activePetId, alreadyConfirmed: false });

    const repeated = await service.confirmPetProfileUpdate(
      { conversationId: conversation.conversationId, draftId: messageId, revision: 1 },
      ownerId,
    );
    expect(repeated).toMatchObject({ petId: activePetId, alreadyConfirmed: true, confirmedAt: confirmed.confirmedAt });

    const stored = await prisma.pet.findUniqueOrThrow({ where: { id: activePetId } });
    // Only diet changed; private fields remain untouched.
    expect(stored.profile).toMatchObject({ diet: "每天 40 克猫粮", address: "朝阳区某小区 2 号楼", phone: "13800000000" });
  });
});
