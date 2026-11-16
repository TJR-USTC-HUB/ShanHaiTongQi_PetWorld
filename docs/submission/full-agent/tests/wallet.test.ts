import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { listIdentityHistory } from "@/server/identity/history";
import { conversationServices } from "@/server/conversation/runtime";
import { getOrderPayment, getWallet, payOrderFromWallet } from "@/server/orders/wallet";

const suffix = `wallet-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = ""; let otherId = ""; let petId = ""; let doneOrderId = ""; let openOrderId = ""; let bigOrderId = ""; let sessionId = "";

describe("模拟余额付款：扣余额、记流水、归档会话", () => {
  beforeAll(async () => {
    ownerId = (await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } })).id;
    otherId = (await prisma.user.create({ data: { displayName: `${suffix}-other`, phone: `${suffix}-other` } })).id;
    petId = (await prisma.pet.create({ data: { ownerId, slug: suffix, name: "付款宠物", species: "狗", profile: {}, publicPrefs: {} } })).id;
    doneOrderId = (await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "COMPLETED", priceCents: 4_500 } })).id;
    openOrderId = (await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "ACCEPTANCE_PENDING", priceCents: 3_000 } })).id;
    bigOrderId = (await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "COMPLETED", priceCents: 90_000 } })).id;
    await prisma.careContractV13.create({ data: { orderId: doneOrderId, version: 1, content: { tasks: [{ code: "CHECKIN" }, { code: "FEED" }, { code: "WATER" }, { code: "CHECKOUT" }] }, requiredEvidence: [], verificationQuestions: [], contractHash: `${suffix}-c`, approvalStatus: "ACTIVE" } });
    sessionId = (await conversationServices.createConversation(ownerId, doneOrderId)).conversationId;
    await prisma.agentMessage.create({ data: { sessionId, role: "user", text: "请为付款宠物安排上门照护" } });
  });
  afterAll(async () => {
    await prisma.walletEntry.deleteMany({ where: { userId: ownerId } });
    await prisma.order.deleteMany({ where: { ownerId } });
    await prisma.pet.deleteMany({ where: { ownerId } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, otherId] } } });
  });

  it("新用户有 ¥500 演示余额，并明确标注是模拟的", async () => {
    const wallet = await getWallet(ownerId);
    expect(wallet.balanceCents).toBe(50_000); expect(wallet.simulated).toBe(true); expect(wallet.notice).toContain("模拟");
    expect(await getOrderPayment(doneOrderId)).toEqual({ paid: false, simulated: true });
  });
  it("没验收完成不能付款；别人不能替主人付款；余额不足不扣款", async () => {
    await expect(payOrderFromWallet({ orderId: openOrderId, actorId: ownerId })).rejects.toThrow("服务完成并验收后才能付款");
    await expect(payOrderFromWallet({ orderId: doneOrderId, actorId: otherId })).rejects.toThrow("只有订单的主人可以付款");
    await expect(payOrderFromWallet({ orderId: bigOrderId, actorId: ownerId })).rejects.toThrow("模拟余额不足");
    expect((await getWallet(ownerId)).balanceCents).toBe(50_000);
    expect(await prisma.walletEntry.count({ where: { userId: ownerId } })).toBe(0);
  });
  it("付款扣除订单金额、记流水和订单事件，并把这次会话归入历史", async () => {
    const before = await conversationServices.readLatestConversation(ownerId);
    // 订单已验收完成：按《会话归档协议》，这次会话读取时就已归档，不再是当前会话（付款只是记账）
    expect(before?.conversationId).not.toBe(sessionId);
    const paid = await payOrderFromWallet({ orderId: doneOrderId, actorId: ownerId });
    expect(paid).toMatchObject({ paid: true, simulated: true, amountCents: 4_500, balanceAfterCents: 45_500, alreadyPaid: false });
    expect((await getWallet(ownerId)).balanceCents).toBe(45_500);
    expect(await prisma.walletEntry.findFirstOrThrow({ where: { orderId: doneOrderId } })).toMatchObject({ amountCents: -4_500, balanceAfterCents: 45_500, simulated: true, kind: "ORDER_PAYMENT" });
    expect(await prisma.orderEventV13.count({ where: { orderId: doneOrderId, eventType: "ORDER_PAID" } })).toBe(1);
    expect((await prisma.agentSession.findUniqueOrThrow({ where: { id: sessionId } })).phase).toBe("ARCHIVED");
    // 下一个需求：没有进行中的会话，开启新的会话
    expect(await conversationServices.readLatestConversation(ownerId)).toBeNull();
    const next = await conversationServices.getOrCreateConversation(ownerId);
    expect(next.conversationId).not.toBe(sessionId);
  });
  it("重复付款只扣一次（返回第一次的结果）", async () => {
    const again = await payOrderFromWallet({ orderId: doneOrderId, actorId: ownerId });
    expect(again).toMatchObject({ paid: true, alreadyPaid: true, amountCents: 4_500, balanceCents: 45_500 });
    expect((await getWallet(ownerId)).balanceCents).toBe(45_500);
    expect(await prisma.walletEntry.count({ where: { orderId: doneOrderId } })).toBe(1);
  });
  it("并发点击两次也只扣一次", async () => {
    const order = await prisma.order.create({ data: { ownerId, petId, source: "PLATFORM_MATCHED", status: "COMPLETED", priceCents: 1_000 } });
    const results = await Promise.allSettled([payOrderFromWallet({ orderId: order.id, actorId: ownerId }), payOrderFromWallet({ orderId: order.id, actorId: ownerId })]);
    expect(results.some((item) => item.status === "fulfilled")).toBe(true);
    expect(await prisma.walletEntry.count({ where: { orderId: order.id } })).toBe(1);
    expect((await getWallet(ownerId)).balanceCents).toBe(44_500);
  });
  it("历史会话带标题（概括任务）、时间和归档状态；空会话不进历史", async () => {
    const history = await listIdentityHistory(ownerId, "owner");
    if (history.mode !== "owner") throw new Error("expected owner mode");
    const item = history.sessions.find((row) => row.id === sessionId);
    expect(item).toMatchObject({ title: "付款宠物 · 上门喂食、换水", archived: true, orderId: doneOrderId, orderStatus: "COMPLETED" });
    expect(item?.updatedAt).toBeInstanceOf(Date);
    expect(history.sessions.every((row) => row.title !== "")).toBe(true);
    // 刚开的、什么都没说的新会话：接口返回但标记为 empty，手机端不显示
    const blank = history.sessions.find((row) => row.orderId === null && row.title === "新对话");
    expect(blank?.empty).toBe(true);
    expect(item?.empty).toBe(false);
  });
});
