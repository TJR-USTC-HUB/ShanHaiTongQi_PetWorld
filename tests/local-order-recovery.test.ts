import { afterAll, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { conversationStateSchema, type ConversationState } from "@/lib/contracts";
import { prisma } from "@/server/db";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";
import { createConversationService } from "@/server/agent/conversation";
import { MemoryAgentExecutionStore } from "@/server/agent/execution-store";
import { createLlmAdapter } from "@/server/ai/llm";
import { approveProductContract, createPlatformOrderFromConversation, getProductOrder, providerAcceptProductOrder, selectProductProvider, updateProductContractDetails } from "@/server/orders/product-system";
import { acceptOrderByProvider, createCareContractVersion, createOrder } from "@/server/orders/state-machine";

const domain = new PrismaConversationDomainServices();
const userIds: string[] = [];
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const completeRequest = { serviceType: "CAT_HOME_VISIT" as const, preferredStart: "2030-01-02T09:00:00+08:00", preferredEnd: "2030-01-02T10:00:00+08:00", district: "海淀区", budgetCents: 8_000 };
const completeDetails = { vaccinationStatus: "主人说明已接种，未作医疗核实", waterType: "常温纯净水", suppliesLocation: "客厅用品柜", emergencyPlan: "异常时先联系主人，无法联系则通知运营人工处理，不擅自处理", cancellationTerms: "提前一天取消不收费，当天取消须双方另行确认", foodBrand: "本次指定成猫粮", feedingAmountG: 40 };

async function user() {
  const created = await prisma.user.create({ data: { displayName: `本地订单恢复测试 ${suffix}` } });
  userIds.push(created.id);
  return created;
}

async function saveRequest(conversationId: string, ownerId: string, known: ConversationState["context"]["known"]) {
  const state = await domain.readConversation(conversationId, ownerId);
  const next = conversationStateSchema.parse({
    ...state,
    revision: state.revision + 1,
    context: { ...state.context, known },
    requestDraft: { draftId: `request:${conversationId}`, known, sourceSpans: Object.entries(known).map(([field, value]) => ({ field, text: String(value), source: "owner_message" })), missingRequired: [], ownerQuestions: [] },
  });
  await domain.saveConversation(next, ownerId, state.revision, `request:${conversationId}:${next.revision}`);
  return next;
}

async function fixture(known: ConversationState["context"]["known"] = completeRequest, petCount = 1) {
  const owner = await user();
  const pets = await Promise.all(Array.from({ length: petCount }, (_, index) => prisma.pet.create({ data: { ownerId: owner.id, slug: `recovery-${owner.id}-${index}`, name: `恢复测试猫${index + 1}`, species: "猫", profile: {}, publicPrefs: {} } })));
  const state = await domain.createConversation(owner.id);
  await saveRequest(state.conversationId, owner.id, known);
  return { ownerId: owner.id, conversationId: state.conversationId, pets };
}

async function readyReview(numericPetName = false) {
  const f = await fixture();
  if (numericPetName) await prisma.pet.update({ where: { id: f.pets[0]!.id }, data: { name: `联调猫${Date.now()}` } });
  const provider = await user();
  const profile = await prisma.providerProfile.create({ data: { userId: provider.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "本地确认测试", bio: "本地确认测试", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true, latitude: 39.983, longitude: 116.307, serviceRadiusM: 5_000 } });
  const created = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
  await updateProductContractDetails(created.order.id, f.ownerId, completeDetails);
  await selectProductProvider(created.order.id, f.ownerId, profile.id);
  const view = await getProductOrder(created.order.id, f.ownerId);
  const current = view.contractReview.current!;
  const consent = { contractId: current.contractId, contractHash: current.contractHash, quoteCents: view.contractReview.quoteCents!, acceptQuote: true as const, acceptCancellationTerms: true as const };
  return { ...f, orderId: created.order.id, providerUserId: provider.id, providerId: profile.id, view, consent };
}

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("local order confirmation recovery", () => {
  it("serializes concurrent confirmations into one order and one set of state events", async () => {
    const f = await fixture();
    const results = await Promise.all(Array.from({ length: 3 }, () => createPlatformOrderFromConversation(f.conversationId, f.ownerId)));
    expect(new Set(results.map((result) => result.order.id)).size).toBe(1);
    expect(results.every((result) => result.order.status === "PLAN_REVIEW")).toBe(true);
    const orderId = results[0]!.order.id;
    expect(await prisma.order.count({ where: { ownerId: f.ownerId } })).toBe(1);
    expect((await domain.readConversation(f.conversationId, f.ownerId)).orderId).toBe(orderId);
    for (const eventType of ["REQUEST_CONFIRMED", "ORDER_STATUS_NEEDS_INFO", "ORDER_STATUS_PLAN_REVIEW"]) {
      expect(await prisma.orderEventV13.count({ where: { orderId, eventType } })).toBe(1);
    }
  });

  it("completes missing time, location and budget on the bound order", async () => {
    const f = await fixture({ serviceType: "CAT_HOME_VISIT" });
    const first = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(first.order.status).toBe("NEEDS_INFO");
    expect(first.missingRequired).toEqual(expect.arrayContaining(["preferredStart", "district", "budgetCents"]));
    await saveRequest(f.conversationId, f.ownerId, completeRequest);
    const completed = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const replay = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(completed.order.id).toBe(first.order.id);
    expect(replay.order.id).toBe(first.order.id);
    expect(completed.order.status).toBe("PLAN_REVIEW");
    expect(completed.missingRequired).toEqual([]);
    expect(completed.order).toMatchObject({ district: "海淀区", priceCents: null, petId: f.pets[0]!.id });
    expect((completed.order.requestParsed as { known: { budgetCents: number } }).known.budgetCents).toBe(8_000);
    expect(await prisma.order.count({ where: { ownerId: f.ownerId } })).toBe(1);
    expect(await prisma.orderEventV13.count({ where: { orderId: first.order.id, eventType: "REQUEST_UPDATED" } })).toBe(1);
  });

  it("keeps an unsupported location at NEEDS_INFO instead of inventing coordinates", async () => {
    const f = await fixture({ ...completeRequest, district: "未提供受控地点的区域" });
    const result = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(result.order.status).toBe("NEEDS_INFO");
    expect(result.missingRequired).toContain("district");
    expect(result.order.pricingSnapshot).toBeNull();
  });

  it("requires an explicit pet when several authorized pets are possible", async () => {
    const f = await fixture(completeRequest, 2);
    await expect(createPlatformOrderFromConversation(f.conversationId, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.order.count({ where: { ownerId: f.ownerId } })).toBe(0);
    const selected = await createPlatformOrderFromConversation(f.conversationId, f.ownerId, prisma, f.pets[1]!.id);
    expect(selected.order.petId).toBe(f.pets[1]!.id);
    await expect(createPlatformOrderFromConversation(f.conversationId, f.ownerId, prisma, f.pets[0]!.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("rejects another owner's conversation and pet without creating an order", async () => {
    const f = await fixture();
    const other = await fixture();
    await expect(createPlatformOrderFromConversation(f.conversationId, other.ownerId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(createPlatformOrderFromConversation(f.conversationId, f.ownerId, prisma, other.pets[0]!.id)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await prisma.order.count({ where: { ownerId: { in: [f.ownerId, other.ownerId] } } })).toBe(0);
  });

  it("preserves the binding when a later dialogue state omits orderId", async () => {
    const f = await fixture();
    const order = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const state = await domain.readConversation(f.conversationId, f.ownerId);
    const withoutBinding = conversationStateSchema.parse({ ...state, orderId: undefined, revision: state.revision + 1 });
    await domain.saveConversation(withoutBinding, f.ownerId, state.revision, `omit-binding:${f.conversationId}`);
    expect((await domain.readConversation(f.conversationId, f.ownerId)).orderId).toBe(order.order.id);
    expect((await createPlatformOrderFromConversation(f.conversationId, f.ownerId)).order.id).toBe(order.order.id);
    const stale = conversationStateSchema.parse({ ...withoutBinding, revision: state.revision + 1 });
    await expect(domain.saveConversation(stale, f.ownerId, state.revision, `stale-binding:${f.conversationId}`)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await domain.readConversation(f.conversationId, f.ownerId)).orderId).toBe(order.order.id);
  });

  it("rejects an explicit cross-owner binding and never converts merchant source", async () => {
    const f = await fixture();
    const other = await fixture();
    const merchantOrder = await createOrder({ ownerId: other.ownerId, petId: other.pets[0]!.id, source: "MERCHANT_OWNED" });
    const state = await domain.readConversation(f.conversationId, f.ownerId);
    await expect(domain.saveConversation({ ...state, orderId: merchantOrder.id, revision: state.revision + 1 }, f.ownerId, state.revision, "wrong-binding")).rejects.toMatchObject({ code: "FORBIDDEN" });
    const ownState = await domain.readConversation(other.conversationId, other.ownerId);
    await domain.saveConversation({ ...ownState, orderId: merchantOrder.id, revision: ownState.revision + 1 }, other.ownerId, ownState.revision, "merchant-binding");
    await expect(createPlatformOrderFromConversation(other.conversationId, other.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: merchantOrder.id } })).source).toBe("MERCHANT_OWNED");
  });

  it("retries owner approval and provider acceptance without duplicate visits or tasks", async () => {
    const f = await fixture();
    const providerUser = await user();
    const profile = await prisma.providerProfile.create({ data: { userId: providerUser.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "本地联调示例", bio: "本地联调示例", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true, latitude: 39.983, longitude: 116.307, serviceRadiusM: 5_000, tierPricing: [{ maxDistanceM: 3000, priceCents: 6100 }, { maxDistanceM: 5000, priceCents: 7100 }] } });
    const created = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    await updateProductContractDetails(created.order.id, f.ownerId, completeDetails);
    await selectProductProvider(created.order.id, f.ownerId, profile.id);
    const review = (await getProductOrder(created.order.id, f.ownerId)).contractReview;
    expect(review.blockingReasons).toEqual([]);
    expect(review.quoteCents).toBe(6100);
    const contract = review.current!;
    const consent = { contractId: contract.contractId, contractHash: contract.contractHash, quoteCents: review.quoteCents!, acceptQuote: true as const, acceptCancellationTerms: true as const };
    const approvals = await Promise.all([approveProductContract(contract.contractId, f.ownerId, prisma, consent), approveProductContract(contract.contractId, f.ownerId, prisma, consent)]);
    expect(approvals[0]!.contract.approvedByOwnerAt).toEqual(approvals[1]!.contract.approvedByOwnerAt);
    expect(approvals[0]!.contract.approvalStatus).toBe("OWNER_CONFIRMED");
    expect(approvals.every((result) => result.order.status === "PROVIDER_PENDING")).toBe(true);
    expect(await prisma.visitV13.count({ where: { orderId: created.order.id } })).toBe(0);
    const providerPreview = await getProductOrder(created.order.id, providerUser.id);
    expect(providerPreview.contractReview.current?.plan?.tasks).toHaveLength(6);
    expect(providerPreview.contractReview.current?.plan?.tasks.find((task) => task.code === "FEED")?.evidenceRequirements).toContain("FEED_AMOUNT_TEXT");
    expect(providerPreview.contractReview.details).toEqual({});
    expect(providerPreview.serviceAddress).toBeNull();
    expect(JSON.stringify(providerPreview)).not.toContain("expectedAnswer");
    const accepted = await Promise.all([providerAcceptProductOrder(created.order.id, providerUser.id, prisma, consent), providerAcceptProductOrder(created.order.id, providerUser.id, prisma, consent)]);
    expect(accepted[0]!.visit.id).toBe(accepted[1]!.visit.id);
    expect(accepted.every((result) => result.order.status === "CONFIRMED")).toBe(true);
    expect(await prisma.visitV13.count({ where: { orderId: created.order.id } })).toBe(1);
    expect(await prisma.taskV13.count({ where: { orderId: created.order.id } })).toBe(6);
    expect(await prisma.orderEventV13.count({ where: { orderId: created.order.id, eventType: "PROVIDER_ACCEPTED" } })).toBe(1);
    await expect(acceptOrderByProvider({ orderId: created.order.id, providerUserId: providerUser.id, quoteCents: 1, idempotencyKey: `provider-accept:${created.order.id}` })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(providerAcceptProductOrder(created.order.id, f.ownerId, prisma, consent)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const final = (await getProductOrder(created.order.id, f.ownerId)).contractReview;
    expect(final.ownerConfirmed).toBe(true);
    expect(final.providerConfirmed).toBe(true);
    expect(final.current?.status).toBe("ACTIVE");
    expect(final.budgetCents).toBe(8_000);
    expect(final.quoteCents).toBe(6_100);
    expect(final.conflicts.every((conflict) => conflict.resolved)).toBe(true);
    expect(final.resolutionEventIds).toHaveLength(2);
    const safe = await getProductOrder(created.order.id, providerUser.id);
    expect(JSON.stringify(safe)).not.toContain("expectedAnswer");
    expect(JSON.stringify(safe)).not.toContain("expectedSource");
    expect(safe.contractReview.details).toEqual({});
  });

  it("redacts private text in the provider's contract preview before acceptance", async () => {
    const f = await readyReview();
    const saved = await prisma.careContractV13.findUniqueOrThrow({ where: { id: f.consent.contractId } });
    const content = JSON.parse(JSON.stringify(saved.content)) as Record<string, unknown>;
    const tasks = content.tasks as Array<Record<string, unknown>>;
    tasks[0] = { ...tasks[0], instruction: "请到海淀路88号，手机：13900001111；门锁密码：246810。" };
    const notes = content.specialInstructions as Array<Record<string, unknown>>;
    notes[0] = { ...notes[0], text: "电话：13900001111；门锁密码：246810。" };
    await prisma.careContractV13.update({ where: { id: saved.id }, data: { content: content as Prisma.InputJsonValue } });
    const preview = await getProductOrder(f.orderId, f.providerUserId);
    expect(preview.contractReview.current?.plan?.tasks).toHaveLength(6);
    expect(JSON.stringify(preview)).not.toContain("13900001111");
    expect(JSON.stringify(preview)).not.toContain("246810");
    expect(JSON.stringify(preview)).not.toContain("海淀路88号");
  });

  it("does not partly approve a protocol while the order still needs information", async () => {
    const f = await fixture({ serviceType: "CAT_HOME_VISIT" });
    const created = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const contract = await createCareContractVersion({ orderId: created.order.id, actorId: f.ownerId, contractHash: `missing-${suffix}`, content: { tasks: [] } });
    await expect(approveProductContract(contract.id, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.careContractV13.findUniqueOrThrow({ where: { id: contract.id } })).approvalStatus).toBe("DRAFT");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.order.id } })).ownerConfirmedAt).toBeNull();
  });

  it("rejects missing details, missing consent and changed quote instead of activating a template", async () => {
    const f = await readyReview();
    await expect(approveProductContract(f.consent.contractId, f.ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(approveProductContract(f.consent.contractId, f.ownerId, prisma, { ...f.consent, quoteCents: f.consent.quoteCents + 1 })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(approveProductContract(f.consent.contractId, f.ownerId, prisma, { ...f.consent, contractHash: "0".repeat(64) })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(providerAcceptProductOrder(f.orderId, f.providerUserId, prisma, f.consent)).rejects.toMatchObject({ code: "CONFLICT" });
    await prisma.order.update({ where: { id: f.orderId }, data: { pricingSnapshot: { serviceLocation: { latitude: 39.983, longitude: 116.307 }, quoteCents: 3_000, contractReview: { details: { ...completeDetails, emergencyPlan: undefined } } } } });
    const missing = (await getProductOrder(f.orderId, f.ownerId)).contractReview;
    expect(missing.canOwnerConfirm).toBe(false);
    await expect(approveProductContract(f.consent.contractId, f.ownerId, prisma, f.consent)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.visitV13.count({ where: { orderId: f.orderId } })).toBe(0);
  });

  it("requires the new exact version after the owner changes care details", async () => {
    const f = await readyReview();
    await approveProductContract(f.consent.contractId, f.ownerId, prisma, f.consent);
    const old = await prisma.careContractV13.findUniqueOrThrow({ where: { id: f.consent.contractId } });
    const revised = await updateProductContractDetails(f.orderId, f.ownerId, { waterType: "本次改为常温凉白开" });
    expect(revised.contract.version).toBe(old.version + 1);
    expect(revised.contract.id).not.toBe(old.id);
    expect((await prisma.careContractV13.findUniqueOrThrow({ where: { id: old.id } })).content).toEqual(old.content);
    expect((await prisma.careContractV13.findUniqueOrThrow({ where: { id: old.id } })).approvedByOwnerAt).toEqual(old.approvedByOwnerAt);
    await expect(providerAcceptProductOrder(f.orderId, f.providerUserId, prisma, f.consent)).rejects.toMatchObject({ code: "CONFLICT" });
    const view = (await getProductOrder(f.orderId, f.ownerId)).contractReview;
    expect(view.ownerConfirmed).toBe(false);
    const consent = { ...f.consent, contractId: view.current!.contractId, contractHash: view.current!.contractHash };
    await approveProductContract(consent.contractId, f.ownerId, prisma, consent);
    const accepted = await providerAcceptProductOrder(f.orderId, f.providerUserId, prisma, consent);
    expect(accepted.tasks.every((task) => task.contractVersion === revised.contract.version)).toBe(true);
    await expect(updateProductContractDetails(f.orderId, f.ownerId, { waterType: "已生效后不再改原标准" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("treats exact details and provider selection retries as one proposal", async () => {
    const f = await readyReview();
    const count = await prisma.careContractV13.count({ where: { orderId: f.orderId } });
    await updateProductContractDetails(f.orderId, f.ownerId, completeDetails);
    await selectProductProvider(f.orderId, f.ownerId, f.providerId);
    expect(await prisma.careContractV13.count({ where: { orderId: f.orderId } })).toBe(count);
  });

  it("rejects a contract from another order even when the owner owns both", async () => {
    const f = await readyReview();
    await expect(approveProductContract(f.consent.contractId, f.ownerId, prisma, f.consent, "another-order")).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await prisma.careContractV13.findUniqueOrThrow({ where: { id: f.consent.contractId } })).approvalStatus).toBe("DRAFT");
  });

  it("rejects private contact data in model-bound care details", async () => {
    const f = await fixture();
    const created = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    await expect(updateProductContractDetails(created.order.id, f.ownerId, { emergencyPlan: "联系主人电话13800000000" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await prisma.orderEventV13.count({ where: { orderId: created.order.id, eventType: "CONTRACT_DETAILS_UPDATED" } })).toBe(0);
  });

  it("keeps an authorized pet reference grounded even when the display name contains long digits", async () => {
    const f = await readyReview(true);
    expect(f.view.contractReview.blockingReasons).toEqual([]);
    expect(f.view.contractReview.canOwnerConfirm).toBe(true);
  });

  it("preserves saved care details when chat later completes the same NEEDS_INFO order", async () => {
    const f = await fixture({ serviceType: "CAT_HOME_VISIT", district: "海淀区" });
    const first = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(first.order.status).toBe("NEEDS_INFO");
    await updateProductContractDetails(first.order.id, f.ownerId, completeDetails);
    await saveRequest(f.conversationId, f.ownerId, completeRequest);
    const recovered = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(recovered.order.id).toBe(first.order.id);
    expect(recovered.order.status).toBe("PLAN_REVIEW");
    const review = (await getProductOrder(first.order.id, f.ownerId)).contractReview;
    expect(review.details).toMatchObject(completeDetails);
    expect(await prisma.order.count({ where: { ownerId: f.ownerId } })).toBe(1);
  });

  it("syncs owner-edited request facts into dialogue without sending care details to its context", async () => {
    const f = await fixture();
    const first = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const edited = { ...completeDetails, preferredStart: "2030-01-03T11:00:00+08:00", preferredEnd: "2030-01-03T12:00:00+08:00", budgetCents: 9_000, district: "朝阳区" };
    const before = await domain.readConversation(f.conversationId, f.ownerId);
    await updateProductContractDetails(first.order.id, f.ownerId, edited);
    const synced = await domain.readConversation(f.conversationId, f.ownerId);
    expect(synced.revision).toBe(before.revision + 1);
    expect(synced.context.known).toMatchObject({ preferredStart: edited.preferredStart, budgetCents: 9_000, district: "朝阳区", serviceAddressRef: "preset:朝阳区" });
    expect(synced.requestDraft?.known).toMatchObject({ preferredStart: edited.preferredStart, budgetCents: 9_000 });
    expect(synced.requestDraft?.sourceSpans).toContainEqual({ field: "budgetCents", text: "9000", source: "owner_message" });
    expect(JSON.stringify(synced.context)).not.toContain(completeDetails.suppliesLocation);
    expect(JSON.stringify(synced.context)).not.toContain(completeDetails.emergencyPlan);
    const dialogue = createConversationService({ services: domain, store: new MemoryAgentExecutionStore(), adapter: createLlmAdapter({ env: { AI_MODE: "fake" } }) });
    await dialogue.respond({ conversationId: f.conversationId, messageId: "after-form-update", message: "本次不喂零食。" }, f.ownerId);
    const afterChat = await domain.readConversation(f.conversationId, f.ownerId);
    expect(afterChat.requestDraft?.known).toMatchObject({ preferredStart: edited.preferredStart, budgetCents: 9_000 });
    const replay = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    expect(replay.order.id).toBe(first.order.id);
    expect((replay.order.requestParsed as { known: { preferredStart: string; budgetCents: number } }).known).toMatchObject({ preferredStart: edited.preferredStart, budgetCents: 9_000 });
  });

  it("rejects a pending old conversation revision after a form writes safe request facts", async () => {
    const f = await fixture();
    const first = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const old = await domain.readConversation(f.conversationId, f.ownerId);
    await updateProductContractDetails(first.order.id, f.ownerId, { budgetCents: 9_000 });
    await expect(domain.saveConversation({ ...old, revision: old.revision + 1 }, f.ownerId, old.revision, "old-turn-before-form")).rejects.toMatchObject({ code: "CONFLICT" });
    const current = await domain.readConversation(f.conversationId, f.ownerId);
    expect(current.requestDraft?.known.budgetCents).toBe(9_000);
    expect(current.orderId).toBe(first.order.id);
  });

  it("uses the same lock order for concurrent form completion and chat confirmation", async () => {
    const f = await fixture({ serviceType: "CAT_HOME_VISIT", district: "海淀区" });
    const first = await createPlatformOrderFromConversation(f.conversationId, f.ownerId);
    const outcomes = await Promise.allSettled([
      updateProductContractDetails(first.order.id, f.ownerId, { ...completeDetails, ...completeRequest }),
      createPlatformOrderFromConversation(f.conversationId, f.ownerId),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: first.order.id } });
    expect(saved.status).toBe("PLAN_REVIEW");
    expect((saved.requestParsed as { known: { budgetCents: number } }).known.budgetCents).toBe(8_000);
    expect((await getProductOrder(first.order.id, f.ownerId)).contractReview.details).toMatchObject(completeDetails);
    expect(await prisma.order.count({ where: { ownerId: f.ownerId } })).toBe(1);
  });
});
