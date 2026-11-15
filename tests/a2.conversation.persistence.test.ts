import { afterEach, describe, expect, it } from "vitest";
import { conversationStateSchema } from "@/lib/contracts";
import { prisma } from "@/server/db";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";

const createdUsers: string[] = [];
afterEach(async () => {
  for (const id of createdUsers.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

describe("durable conversation domain port", () => {
  it("reopens one owner conversation instead of creating a session per page or pet", async () => {
    const user = await prisma.user.create({ data: { displayName: "统一会话测试用户" } });
    createdUsers.push(user.id);
    const domain = new PrismaConversationDomainServices();
    const first = await domain.getOrCreateConversation(user.id);
    const second = await domain.getOrCreateConversation(user.id);
    const latest = await domain.readLatestConversation(user.id);
    expect(second.conversationId).toBe(first.conversationId);
    expect(latest?.conversationId).toBe(first.conversationId);
    expect(await prisma.agentSession.count({ where: { ownerId: user.id } })).toBe(1);
  });

  it("authorizes profile context with a private-field allow-list and persists history", async () => {
    const user = await prisma.user.create({ data: { displayName: "对话测试用户" } });
    createdUsers.push(user.id);
    await prisma.pet.create({ data: { ownerId: user.id, slug: `persist-${user.id}`, name: "奶糖", species: "猫", profile: { color: "白色", diet: "鸡肉粮", address: "不应进入模型", phone: "13800000000" }, publicPrefs: { isPublic: false } } });
    const domain = new PrismaConversationDomainServices();
    const state = await domain.createConversation(user.id);
    expect(state.context.pets[0]).toMatchObject({ name: "奶糖", diet: "鸡肉粮" });
    expect(JSON.stringify(state.context)).not.toContain("不应进入模型");
    expect(JSON.stringify(state.context)).not.toContain("13800000000");
    const first = await domain.appendMessage({ sessionId: state.conversationId, actorId: user.id, role: "user", text: "我有一只猫", clientMessageId: "m-1" });
    const replay = await domain.appendMessage({ sessionId: state.conversationId, actorId: user.id, role: "user", text: "我有一只猫", clientMessageId: "m-1" });
    expect(replay.id).toBe(first.id);
    await expect(domain.appendMessage({ sessionId: state.conversationId, actorId: user.id, role: "user", text: "篡改文本", clientMessageId: "m-1" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await domain.readConversationHistory(state.conversationId, user.id)).map((message) => message.text)).toEqual(["我有一只猫"]);
    for (let index = 0; index < 10; index++) {
      const message = await domain.appendMessage({ sessionId: state.conversationId, actorId: user.id,
        role: index % 2 ? "assistant" : "user", text: `后续消息${index}`, clientMessageId: `recent-${index}` });
      await prisma.agentMessage.update({ where: { id: message.id }, data: { createdAt: new Date(Date.UTC(2030, 0, 1, 0, 0, index)) } });
    }
    expect((await domain.readConversationHistory(state.conversationId, user.id, 4)).map((message) => message.text))
      .toEqual(["后续消息6", "后续消息7", "后续消息8", "后续消息9"]);
    await expect(domain.readConversationHistory(state.conversationId, "another-owner", 4)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const located = await domain.setServiceLocation({ conversationId: state.conversationId, actorId: user.id, serviceAddressRef: "preset:海淀区", district: "海淀区" });
    expect(located.context.known).toMatchObject({ serviceAddressRef: "preset:海淀区", district: "海淀区" });
  });

  it("saves one draft transaction and confirms only the selected card idempotently", async () => {
    const user = await prisma.user.create({ data: { displayName: "确认测试用户" } });
    createdUsers.push(user.id);
    const domain = new PrismaConversationDomainServices();
    const initial = await domain.createConversation(user.id);
    const next = conversationStateSchema.parse({ ...initial, revision: 1, petDrafts: [{ draftId: "draft-one", revision: 1, fields: { name: "小雪", species: "猫", color: "白色" }, sourceSpans: [], missingFields: [] }] });
    await domain.saveConversation(next, user.id, 0, "turn-1");
    await expect(domain.saveConversation(next, user.id, 0, "turn-1")).resolves.toBeUndefined();
    const [result, replay] = await Promise.all([
      domain.confirmPetDraft({ conversationId: initial.conversationId, draftId: "draft-one", draftRevision: 1 }, user.id, "confirm-1"),
      domain.confirmPetDraft({ conversationId: initial.conversationId, draftId: "draft-one", draftRevision: 1 }, user.id, "confirm-1"),
    ]);
    expect(replay).toEqual(result);
    expect(await prisma.pet.count({ where: { id: result.petId, ownerId: user.id } })).toBe(1);
  });
});

