import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import {
  ConversationPersistenceError,
  PrismaConversationDomainServices,
  type ConversationMessage,
} from "@/server/conversation/prisma";
import type { ConversationState } from "@/lib/contracts";

/**
 * Real PostgreSQL integration coverage for admin ManagedRecordState archive of
 * conversations. Asserts that the runtime write gate (advisory-locked inside
 * the same transaction as the write) hides an archived session from the
 * "current" slot, keeps historical reads working, blocks append/save, and
 * that restore re-opens writes.
 *
 * Isolation: every fixture carries a unique scope tag; cleanup deletes only
 * ids created by this file.
 */

const scope = `conversation-managed-${randomUUID()}`;

const created: {
  userIds: string[];
  petIds: string[];
  sessionIds: string[];
  states: Array<{ resource: string; recordId: string }>;
} = { userIds: [], petIds: [], sessionIds: [], states: [] };

let ownerId = "";
let otherOwnerId = "";
let petId = "";
let archivedPetId = "";
const service = new PrismaConversationDomainServices(prisma);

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
      species: "cat",
      profile: { color: "黑色" },
      publicPrefs: { isPublic: false },
    },
  });
  created.petIds.push(pet.id);
  return pet.id;
}

async function trackState(recordId: string) {
  if (!created.states.some((s) => s.resource === "conversations" && s.recordId === recordId)) {
    created.states.push({ resource: "conversations", recordId });
  }
}

async function setConversationState(recordId: string, input: { archivedAt?: Date | null; disabledAt?: Date | null }) {
  await prisma.managedRecordState.upsert({
    where: { resource_recordId: { resource: "conversations", recordId } },
    create: {
      resource: "conversations",
      recordId,
      reason: "会话运行时门禁集成测试",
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
  await trackState(recordId);
}

async function setPetState(pet: string, input: { archivedAt?: Date | null }) {
  await prisma.managedRecordState.upsert({
    where: { resource_recordId: { resource: "pets", recordId: pet } },
    create: {
      resource: "pets",
      recordId: pet,
      reason: "宠物上下文剔除集成测试",
      changedByAdminId: "test",
      archivedAt: input.archivedAt ?? null,
    },
    update: { archivedAt: input.archivedAt ?? null, revision: { increment: 1 } },
  });
  if (!created.states.some((s) => s.resource === "pets" && s.recordId === pet)) {
    created.states.push({ resource: "pets", recordId: pet });
  }
}

function nextState(base: ConversationState, patch: Partial<ConversationState>): ConversationState {
  const next = { ...base, ...patch, revision: base.revision + 1 };
  return next;
}

beforeAll(async () => {
  ownerId = await makeUser("owner");
  otherOwnerId = await makeUser("other");
  petId = await makePet(ownerId, "Mimi");
  archivedPetId = await makePet(ownerId, "Ghost");
});

afterAll(async () => {
  try {
    if (created.states.length > 0) {
      for (const s of created.states) {
        await prisma.managedRecordState.deleteMany({ where: { resource: s.resource, recordId: s.recordId } });
      }
    }
    if (created.sessionIds.length > 0) {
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

describe("会话托管归档运行时门禁", () => {
  it("createConversation 使用真实 owner+pet fixtures", async () => {
    const state = await service.createConversation(ownerId);
    created.sessionIds.push(state.conversationId);
    expect(state.ownerId).toBe(ownerId);
    expect(state.context.pets.map((p) => p.petId)).toContain(petId);
    const persisted = await prisma.agentSession.findUnique({ where: { id: state.conversationId } });
    expect(persisted?.ownerId).toBe(ownerId);
    expect(persisted?.revision).toBe(state.revision);
    await expect(service.createConversation(ownerId, "missing-order")).rejects.toBeInstanceOf(ConversationPersistenceError);
  });

  it("归档会话从 latest 隐藏、历史可读、追加与被拒；恢复后写入重新可用", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);

    const first = await service.appendMessage({
      sessionId: conversation.conversationId,
      actorId: ownerId,
      role: "user",
      text: "请帮我照看猫",
    });
    expect(first.sessionId).toBe(conversation.conversationId);
    expect(first.text).toBe("请帮我照看猫");

    const latestBefore = await service.readLatestConversation(ownerId);
    expect(latestBefore?.conversationId).toBe(conversation.conversationId);

    await setConversationState(conversation.conversationId, { archivedAt: new Date() });

    const latestAfter = await service.readLatestConversation(ownerId);
    expect(latestAfter?.conversationId).not.toBe(conversation.conversationId);

    // Historical read remains intact after admin archive.
    const history = await service.readConversationHistory(conversation.conversationId, ownerId, 10);
    const texts = history.map((m: ConversationMessage) => m.text);
    expect(texts).toContain("请帮我照看猫");

    // Writes are denied while archived.
    await expect(
      service.appendMessage({ sessionId: conversation.conversationId, actorId: ownerId, role: "user", text: "继续" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const snapshot = await service.readConversation(conversation.conversationId, ownerId);
    const bumped = nextState(snapshot, { context: { ...snapshot.context, known: { ...snapshot.context.known, district: "海淀区" } } });
    await expect(
      service.saveConversation(bumped, ownerId, snapshot.revision, `archived-save-${randomUUID()}`),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Restore reopens writes.
    await setConversationState(conversation.conversationId, { archivedAt: null });
    const writable = await service.appendMessage({
      sessionId: conversation.conversationId,
      actorId: ownerId,
      role: "user",
      text: "恢复后继续",
    });
    expect(writable.text).toBe("恢复后继续");

    const restoredLatest = await service.readLatestConversation(ownerId);
    expect(restoredLatest?.conversationId).toBe(conversation.conversationId);
  });

  it("禁用会话同样隐藏 latest 并阻止写入", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);

    await service.appendMessage({ sessionId: conversation.conversationId, actorId: ownerId, role: "user", text: "hello" });
    await setConversationState(conversation.conversationId, { disabledAt: new Date() });

    const latest = await service.readLatestConversation(ownerId);
    expect(latest?.conversationId).not.toBe(conversation.conversationId);
    await expect(
      service.appendMessage({ sessionId: conversation.conversationId, actorId: ownerId, role: "user", text: "blocked" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await setConversationState(conversation.conversationId, { disabledAt: null });
  });

  it("归档宠物不会出现在对话上下文", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);

    const petsBefore = await service.readConversation(conversation.conversationId, ownerId);
    expect(petsBefore.context.pets.map((p) => p.petId)).toContain(petId);

    await setPetState(archivedPetId, { archivedAt: new Date() });
    const petsAfter = await service.readConversation(conversation.conversationId, ownerId);
    expect(petsAfter.context.pets.map((p) => p.petId)).not.toContain(archivedPetId);
    expect(petsAfter.context.pets.map((p) => p.petId)).toContain(petId);

    await setPetState(archivedPetId, { archivedAt: null });
  });

  it("最新会话跳过超过 50 条较新的归档会话以找到更旧的有效会话", async () => {
    // Owner with two sessions: an old valid one and many newer archived ones.
    const oldValid = await service.createConversation(ownerId);
    created.sessionIds.push(oldValid.conversationId);
    await service.appendMessage({ sessionId: oldValid.conversationId, actorId: ownerId, role: "user", text: "旧的有效会话" });

    const archivedIds: string[] = [];
    for (let i = 0; i < 55; i += 1) {
      const archived = await service.createConversation(ownerId);
      created.sessionIds.push(archived.conversationId);
      archivedIds.push(archived.conversationId);
    }
    for (const id of archivedIds) {
      await setConversationState(id, { archivedAt: new Date() });
    }

    // Archived sessions were created after the valid one, so they dominate the
    // naive `take 50` window; the paginated managed-state scan must still find
    // the older live session. It must be a real persisted session row, not just
    // an arbitrary result.
    const latest = await service.readLatestConversation(ownerId);
    expect(latest?.conversationId).toBe(oldValid.conversationId);
    const persistedValid = await prisma.agentSession.findUnique({ where: { id: oldValid.conversationId }, select: { ownerId: true, phase: true } });
    expect(persistedValid?.ownerId).toBe(ownerId);
    expect(persistedValid?.phase).not.toBe("ARCHIVED");
    // The older valid session's message is actually reachable, proving a real
    // live row rather than a short-circuit.
    const validHistory = await service.readConversationHistory(oldValid.conversationId, ownerId, 10);
    expect(validHistory.map((m: ConversationMessage) => m.text)).toContain("旧的有效会话");

    // Historical read of an archived session still works.
    const history = await service.readConversationHistory(archivedIds[0], ownerId, 10);
    expect(Array.isArray(history)).toBe(true);
  });

  it("appendMessage 幂等键对相同内容重放返回同一条消息，对冲突内容拒绝", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    const clientMessageId = `msg-${randomUUID()}`;

    const first = await service.appendMessage({
      sessionId: conversation.conversationId,
      actorId: ownerId,
      role: "user",
      text: "重复消息",
      clientMessageId,
    });
    const replay = await service.appendMessage({
      sessionId: conversation.conversationId,
      actorId: ownerId,
      role: "user",
      text: "重复消息",
      clientMessageId,
    });
    expect(replay.id).toBe(first.id);

    await expect(
      service.appendMessage({
        sessionId: conversation.conversationId,
        actorId: ownerId,
        role: "user",
        text: "不同内容",
        clientMessageId,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("appendMessage 并发相同幂等键+相同载荷只落库一条消息，且与首次并发返回同一 id", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    const clientMessageId = `concurrent-${randomUUID()}`;
    const payload = { sessionId: conversation.conversationId, actorId: ownerId, role: "user" as const, text: "并发同一消息", clientMessageId };

    // Fire concurrently against the real DB: the advisory lock + idempotent
    // pre-read inside the transaction must collapse them to one row.
    const results = await Promise.all([
      service.appendMessage({ ...payload }),
      service.appendMessage({ ...payload }),
      service.appendMessage({ ...payload }),
      service.appendMessage({ ...payload }),
    ]);
    const ids = new Set(results.map((m) => m.id));
    expect(ids.size).toBe(1);
    const [onlyId] = [...ids];

    const persisted = await prisma.agentMessage.findMany({ where: { sessionId: conversation.conversationId, clientMessageId } });
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.id).toBe(onlyId);
    expect(persisted[0]?.text).toBe("并发同一消息");
  });

  it("appendMessage 并发相同幂等键但不同内容时抛出 CONFLICT 且不重复写入", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    const clientMessageId = `conflict-${randomUUID()}`;

    const winners = await Promise.allSettled([
      service.appendMessage({ sessionId: conversation.conversationId, actorId: ownerId, role: "user", text: "第一版内容", clientMessageId }),
      service.appendMessage({ sessionId: conversation.conversationId, actorId: ownerId, role: "user", text: "第二版内容", clientMessageId }),
    ]);

    const fulfilled = winners.filter((r): r is PromiseFulfilledResult<ConversationMessage> => r.status === "fulfilled");
    const rejected = winners.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    // Serialized by the advisory lock: exactly one payload wins, the other must
    // surface the typed conflict (never a raw Prisma error, never a silent dup).
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConversationPersistenceError);
    expect((rejected[0].reason as ConversationPersistenceError).code).toBe("CONFLICT");

    const persisted = await prisma.agentMessage.findMany({ where: { sessionId: conversation.conversationId, clientMessageId } });
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.id).toBe(fulfilled[0].value.id);
  });

  it("非所有者写入被拒绝", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);
    await expect(
      service.appendMessage({ sessionId: conversation.conversationId, actorId: otherOwnerId, role: "user", text: "hijack" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("saveConversation 在事务内门禁：归档后拒绝、恢复后写入门禁通过", async () => {
    const conversation = await service.createConversation(ownerId);
    created.sessionIds.push(conversation.conversationId);

    const before = await service.readConversation(conversation.conversationId, ownerId);
    const next = nextState(before, { context: { ...before.context, known: { ...before.context.known, district: "朝阳区" } } });
    await service.saveConversation(next, ownerId, before.revision, `save-${randomUUID()}`);

    const after = await service.readConversation(conversation.conversationId, ownerId);
    expect(after.revision).toBe(before.revision + 1);

    await setConversationState(conversation.conversationId, { archivedAt: new Date() });
    const blocked = nextState(after, { context: { ...after.context, known: { ...after.context.known, district: "海淀区" } } });
    await expect(
      service.saveConversation(blocked, ownerId, after.revision, `save-${randomUUID()}`),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await setConversationState(conversation.conversationId, { archivedAt: null });
    const restored = nextState(after, { context: { ...after.context, known: { ...after.context.known, district: "丰台区" } } });
    await service.saveConversation(restored, ownerId, after.revision, `save-${randomUUID()}`);
    const final = await service.readConversation(conversation.conversationId, ownerId);
    expect(final.revision).toBe(after.revision + 1);
  });
});
