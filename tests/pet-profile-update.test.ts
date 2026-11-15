import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { createLlmAdapter, type LlmAdapter, type LlmRequest } from "@/server/ai/llm";
import { suggestPetProfileUpdate } from "@/server/conversation/profile-update";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";

const createdUsers: string[] = [];
afterEach(async () => {
  for (const id of createdUsers.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

const pet = { name: "奶糖", species: "猫", birthApprox: "2022", profile: { diet: "原来吃鸡肉粮", address: "朝阳区某小区 2 号楼", phone: "13800000000" } };
function fakeAdapter() { return createLlmAdapter({ env: { AI_MODE: "fake" } }); }
function modelAdapter(content: string, observe?: (request: LlmRequest) => void): LlmAdapter {
  return {
    mode: "real", provider: "deepseek", model: "test", supportsImages: false,
    complete: async (request) => {
      observe?.(request);
      return { mode: "real", provider: "deepseek", model: "test", supportsImages: false,
        content, toolCalls: [], finishReason: "stop" };
    },
    async *stream() { /* unused by profile drafting */ },
  };
}

describe("existing pet profile update draft", () => {
  it("keeps private details out of the model and validates a real proposal", async () => {
    let modelInput = "";
    const result = await suggestPetProfileUpdate({ pet, ownerId: "owner", message: "奶糖的饮食改为每天早晚各喂 40 克猫粮。门锁密码是 1234。",
      adapter: modelAdapter('{"changes":{"diet":"每天早晚各喂 40 克猫粮"}}', (request) => { modelInput = JSON.stringify(request.messages); }) });
    expect(result).toMatchObject({ mode: "real", changes: { diet: "每天早晚各喂 40 克猫粮" } });
    expect(modelInput).not.toContain("1234");
    expect(modelInput).not.toContain("13800000000");
    expect(modelInput).not.toContain("朝阳区某小区");
  });

  it("rejects invented or empty model output and falls back to owner wording", async () => {
    const result = await suggestPetProfileUpdate({ pet, ownerId: "owner", message: "饮食改为每天 40 克猫粮",
      adapter: modelAdapter('{"changes":{"diet":"每天 80 克猫粮"}}') });
    expect(result).toMatchObject({ mode: "fake", changes: { diet: "每天 40 克猫粮" }, fallbackReason: "MODEL_SCHEMA_OR_SOURCE_INVALID" });
    const noFact = await suggestPetProfileUpdate({ pet, ownerId: "owner", message: "请你直接确认保存",
      adapter: modelAdapter("") });
    expect(noFact).toMatchObject({ mode: "fake", changes: null, fallbackReason: "MODEL_EMPTY_OUTPUT" });
  });

  it("stores a draft, requires owner confirmation, and confirms idempotently", async () => {
    const user = await prisma.user.create({ data: { displayName: "档案修改测试" } });
    createdUsers.push(user.id);
    const savedPet = await prisma.pet.create({ data: { ownerId: user.id, slug: `profile-update-${user.id}`, ...pet, publicPrefs: { isPublic: false } } });
    const domain = new PrismaConversationDomainServices();
    const state = await domain.createConversation(user.id);
    const input = { conversationId: state.conversationId, petId: savedPet.id, messageId: "update-one", message: "饮食改为每天 40 克猫粮" };
    const draft = await domain.proposePetProfileUpdate(input, user.id, fakeAdapter());
    expect(draft.draft).toMatchObject({ petId: savedPet.id, revision: 1, changes: { diet: "每天 40 克猫粮" }, mode: "fake" });
    expect((await prisma.pet.findUniqueOrThrow({ where: { id: savedPet.id } })).profile).toMatchObject({ diet: "原来吃鸡肉粮" });
    expect(await domain.proposePetProfileUpdate(input, user.id, fakeAdapter())).toEqual(draft);
    await expect(domain.proposePetProfileUpdate({ ...input, message: "饮食改为每天 80 克猫粮" }, user.id, fakeAdapter())).rejects.toMatchObject({ code: "CONFLICT" });
    const confirmed = await domain.confirmPetProfileUpdate({ conversationId: state.conversationId, draftId: "update-one", revision: 1 }, user.id);
    const repeated = await domain.confirmPetProfileUpdate({ conversationId: state.conversationId, draftId: "update-one", revision: 1 }, user.id);
    expect(confirmed).toMatchObject({ petId: savedPet.id, alreadyConfirmed: false });
    expect(repeated).toMatchObject({ petId: savedPet.id, alreadyConfirmed: true, confirmedAt: confirmed.confirmedAt });
    expect((await prisma.pet.findUniqueOrThrow({ where: { id: savedPet.id } })).profile).toMatchObject({ diet: "每天 40 克猫粮", address: "朝阳区某小区 2 号楼" });
  });

  it("rejects another owner and a stale draft", async () => {
    const owner = await prisma.user.create({ data: { displayName: "档案主人" } });
    const other = await prisma.user.create({ data: { displayName: "其他用户" } });
    createdUsers.push(owner.id, other.id);
    const savedPet = await prisma.pet.create({ data: { ownerId: owner.id, slug: `stale-update-${owner.id}`, ...pet, publicPrefs: { isPublic: false } } });
    const domain = new PrismaConversationDomainServices();
    const state = await domain.createConversation(owner.id);
    const input = { conversationId: state.conversationId, petId: savedPet.id, messageId: "update-two", message: "饮食改为每天 40 克猫粮" };
    await expect(domain.proposePetProfileUpdate(input, other.id, fakeAdapter())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await domain.proposePetProfileUpdate(input, owner.id, fakeAdapter());
    await expect(domain.confirmPetProfileUpdate({ conversationId: state.conversationId, draftId: "update-two", revision: 1 }, other.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await prisma.pet.update({ where: { id: savedPet.id }, data: { profile: { diet: "主人另作修改" } } });
    await expect(domain.confirmPetProfileUpdate({ conversationId: state.conversationId, draftId: "update-two", revision: 1 }, owner.id)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.pet.findUniqueOrThrow({ where: { id: savedPet.id } })).profile).toMatchObject({ diet: "主人另作修改" });
  });
});
