import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { acceptComplaint, closeExpiredAnsweredComplaints, confirmComplaint, createComplaint, reopenComplaint, requestComplaintInfo, resolveComplaint } from "@/server/complaints";
import { executeSimulatedComplaintRefund, getComplaintRefundAvailability } from "@/server/orders/refunds";
import { getOrderPayment, payOrderFromWallet } from "@/server/orders/wallet";
import { OrderError } from "@/server/orders/state-machine";

/**
 * Every test builds its own isolated fixture (owner / sitter / provider / pet /
 * orders) and tears it down in afterEach, so no test observes another test's
 * financial or state residue. Domain rules under test remain unchanged:
 *   - an order without a simulated ORDER_PAYMENT debit cannot reserve a refund;
 *   - a partial refund credits once, idempotently, even under parallel calls;
 *   - a complaint whose refund already executed (refundState DONE) can never be
 *     reset via accept / request-info / reopen;
 *   - cumulative refunds across two complaints cannot exceed the paid amount;
 *   - a fresh full-refund request is rejected once anything was refunded;
 *   - parallel wallet payments ledger exactly one ORDER_PAYMENT.
 */

const key = () => crypto.randomUUID();
const admin = { id: `admin-refund-${crypto.randomUUID()}` };

const DAY = 24 * 60 * 60 * 1000;

/** Wait until an accepted report is old enough for a completed order to accept a complaint. */
const THIRTY_ONE_DAYS_MS = 31 * DAY;
void THIRTY_ONE_DAYS_MS;

type Fixture = {
  ownerId: string;
  sitterId: string;
  petId: string;
  providerId: string;
  paidOrderId: string;
  unpaidOrderId: string;
};

let fixture: Fixture | null = null;

async function buildFixture(): Promise<Fixture> {
  const owner = await prisma.user.create({ data: { displayName: `退款测试主人-${key()}`, walletCents: 0 } });
  const sitter = await prisma.user.create({ data: { displayName: `退款测试宠托师-${key()}` } });
  const pet = await prisma.pet.create({
    data: { ownerId: owner.id, slug: `refund-${key()}`, name: `团子-${key()}`, species: "猫", profile: {}, publicPrefs: {} },
  });
  const provider = await prisma.providerProfile.create({
    data: {
      userId: sitter.id,
      type: "individual",
      serviceTypes: ["CAT_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "测试报价",
      bio: "测试",
      status: "approved",
      linkedPublicPetIds: [],
      isListed: true,
      demoFlag: true,
    },
  });
  const paidOrder = await prisma.order.create({
    data: { source: "PLATFORM_MATCHED", ownerId: owner.id, sitterId: sitter.id, providerId: provider.id, petId: pet.id, status: "IN_PROGRESS", priceCents: 8000 },
  });
  const unpaidOrder = await prisma.order.create({
    data: { source: "PLATFORM_MATCHED", ownerId: owner.id, sitterId: sitter.id, providerId: provider.id, petId: pet.id, status: "IN_PROGRESS", priceCents: 5000 },
  });
  // Simulated ORDER_PAYMENT debit of 8000 on the paid order only; the unpaid
  // order deliberately has no payment row so "unpaid" is a genuine fact.
  await prisma.walletEntry.create({
    data: {
      userId: owner.id,
      orderId: paidOrder.id,
      kind: "ORDER_PAYMENT",
      amountCents: -8000,
      balanceAfterCents: 0,
      idempotencyKey: `order-payment:${paidOrder.id}`,
      simulated: true,
    },
  });
  return { ownerId: owner.id, sitterId: sitter.id, petId: pet.id, providerId: provider.id, paidOrderId: paidOrder.id, unpaidOrderId: unpaidOrder.id };
}

async function destroyFixture(current: Fixture | null): Promise<void> {
  if (!current) return;
  const orderIds = [current.paidOrderId, current.unpaidOrderId].filter(Boolean);
  for (const orderId of orderIds) {
    await prisma.notificationV13.deleteMany({ where: { orderId } });
    await prisma.complaintMessage.deleteMany({ where: { complaint: { orderId } } });
    await prisma.complaint.deleteMany({ where: { orderId } });
    await prisma.orderEventV13.deleteMany({ where: { orderId } });
    await prisma.walletEntry.deleteMany({ where: { orderId } });
    await prisma.order.deleteMany({ where: { id: orderId } });
  }
  if (current.providerId) await prisma.providerProfile.deleteMany({ where: { id: current.providerId } });
  if (current.petId) await prisma.pet.deleteMany({ where: { id: current.petId } });
  if (current.sitterId) await prisma.user.deleteMany({ where: { id: current.sitterId } });
  if (current.ownerId) await prisma.user.deleteMany({ where: { id: current.ownerId } });
}

beforeEach(async () => {
  fixture = await buildFixture();
});

afterEach(async () => {
  await destroyFixture(fixture);
  fixture = null;
});

function fxs(): Fixture {
  if (!fixture) throw new Error("fixture missing");
  return fixture;
}

const complaintInput = (orderId: string, override: Record<string, unknown> = {}) => ({
  orderId,
  category: "FEE_DISPUTE" as const,
  description: "测试退款场景。",
  mediaIds: [],
  requestedResolution: "退款",
  idempotencyKey: key(),
  ...override,
});

async function makeAnswerableComplaint(orderId: string) {
  const complaint = await createComplaint({ id: fxs().ownerId }, complaintInput(orderId));
  await acceptComplaint(complaint.id, admin, key());
  return complaint;
}

describe("模拟退款：真实可用余额、幂等与累计上限", () => {
  it("未付款订单拒绝记录退款", async () => {
    const suite = fxs();
    const complaint = await makeAnswerableComplaint(suite.unpaidOrderId);
    await expect(
      resolveComplaint(complaint.id, admin, {
        verdict: "UPHELD",
        resolutionType: "REFUND_PARTIAL",
        refundCents: 1000,
        reply: "同意退款。",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const stored = await prisma.complaint.findUniqueOrThrow({ where: { id: complaint.id } });
    expect(stored.refundState).toBe("NONE");
    expect(stored.refundCents).toBe(0);
    const availability = await getComplaintRefundAvailability({ complaintId: complaint.id, orderId: suite.unpaidOrderId });
    expect(availability.paidCents).toBe(0);
    expect(availability.reservableCents).toBe(0);
  });

  it("部分退款按真实模拟支付入账，并只执行一次（含并行重复请求）", async () => {
    const suite = fxs();
    const complaint = await makeAnswerableComplaint(suite.paidOrderId);
    const availability = await getComplaintRefundAvailability({ complaintId: complaint.id, orderId: suite.paidOrderId });
    expect(availability.paidCents).toBe(8000);
    expect(availability.reservableCents).toBe(8000);

    const resolved = await resolveComplaint(complaint.id, admin, {
      verdict: "PARTLY_UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 3000,
      reply: "同意部分退款。",
      idempotencyKey: key(),
    });
    expect(resolved.refundState).toBe("PENDING");
    expect(resolved.refundCents).toBe(3000);

    // Two parallel executions with distinct request keys: exactly one credits.
    const requestKeyA = key();
    const requestKeyB = key();
    const outcomes = await Promise.allSettled([
      executeSimulatedComplaintRefund({ complaintId: complaint.id, adminId: admin.id, idempotencyKey: requestKeyA }),
      executeSimulatedComplaintRefund({ complaintId: complaint.id, adminId: admin.id, idempotencyKey: requestKeyB }),
    ]);
    const fulfilled = outcomes.filter((o): o is PromiseFulfilledResult<Awaited<ReturnType<typeof executeSimulatedComplaintRefund>>> => o.status === "fulfilled");
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === "rejected");
    // Either both succeed (one is alreadyRefunded) or the loser sees the winner; no double credit.
    for (const settled of fulfilled) {
      expect(settled.value.simulated).toBe(true);
      expect(settled.value.refundCents).toBe(3000);
    }
    for (const settled of rejected) {
      expect(settled.reason instanceof OrderError).toBe(true);
    }
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } });
    expect(owner.walletCents).toBe(3000);
    expect((await prisma.complaint.findUniqueOrThrow({ where: { id: complaint.id } })).refundState).toBe("DONE");
    expect(await prisma.walletEntry.count({ where: { orderId: suite.paidOrderId, kind: { startsWith: "ORDER_REFUND:" } } })).toBe(1);

    // A later sequential execution returns the same receipt and does not re-credit.
    const receipt = fulfilled[0]?.value;
    expect(receipt).toBeDefined();
    const repeat = await executeSimulatedComplaintRefund({ complaintId: complaint.id, adminId: admin.id, idempotencyKey: key() });
    expect(repeat.walletEntryId).toBe(receipt!.walletEntryId);
    expect(repeat.alreadyRefunded).toBe(true);
    expect(repeat.refundCents).toBe(3000);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } })).walletCents).toBe(3000);
  });

  it("已执行退款的投诉不能被受理/请说明/重开清空财务状态", async () => {
    const suite = fxs();
    const complaint = await makeAnswerableComplaint(suite.paidOrderId);
    await resolveComplaint(complaint.id, admin, {
      verdict: "PARTLY_UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 1000,
      reply: "同意部分退款。",
      idempotencyKey: key(),
    });
    const receipt = await executeSimulatedComplaintRefund({ complaintId: complaint.id, adminId: admin.id, idempotencyKey: key() });
    expect(receipt.refundCents).toBe(1000);

    await expect(acceptComplaint(complaint.id, admin, key())).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      requestComplaintInfo(complaint.id, admin, { target: "RESPONDENT", message: "请补充说明。", idempotencyKey: key() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(reopenComplaint(complaint.id, { id: suite.ownerId }, key())).rejects.toMatchObject({ code: "CONFLICT" });

    const after = await prisma.complaint.findUniqueOrThrow({ where: { id: complaint.id } });
    expect(after.refundState).toBe("DONE");
    expect(after.refundCents).toBe(1000);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } })).walletCents).toBe(1000);
  });

  it("跨两件投诉的累计退款不得超过已付金额（先真实关闭第一件再开第二件）", async () => {
    const suite = fxs();

    // First complaint: partial refund of 3000, execute it, then genuinely close it
    // through the real closeComplaint workflow before creating the next one.
    const first = await makeAnswerableComplaint(suite.paidOrderId);
    await resolveComplaint(first.id, admin, {
      verdict: "PARTLY_UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 3000,
      reply: "同意部分退款。",
      idempotencyKey: key(),
    });
    const firstReceipt = await executeSimulatedComplaintRefund({ complaintId: first.id, adminId: admin.id, idempotencyKey: key() });
    expect(firstReceipt.refundCents).toBe(3000);
    const confirmKey = key();
    const closed = await confirmComplaint(first.id, { id: suite.ownerId }, confirmKey);
    expect(closed.status).toBe("CLOSED");

    // Confirm second complaint sees the remaining balance of 4000 only.
    const availability = await getComplaintRefundAvailability({ complaintId: "none", orderId: suite.paidOrderId });
    expect(availability.paidCents).toBe(8000);
    expect(availability.refundedCents).toBe(3000);
    expect(availability.reservableCents).toBe(5000);

    const second = await makeAnswerableComplaint(suite.paidOrderId);
    await expect(
      resolveComplaint(second.id, admin, {
        verdict: "UPHELD",
        resolutionType: "REFUND_PARTIAL",
        refundCents: 6000,
        reply: "超额退款。",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const ok = await resolveComplaint(second.id, admin, {
      verdict: "UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 5000,
      reply: "退剩余余额。",
      idempotencyKey: key(),
    });
    expect(ok.refundState).toBe("PENDING");
    const secondReceipt = await executeSimulatedComplaintRefund({ complaintId: second.id, adminId: admin.id, idempotencyKey: key() });
    expect(secondReceipt.refundCents).toBe(5000);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } })).walletCents).toBe(8000);

    await confirmComplaint(second.id, { id: suite.ownerId }, key());
    // A third FULL refund must be refused once anything was refunded.
    const third = await createComplaint({ id: suite.ownerId }, complaintInput(suite.paidOrderId));
    await acceptComplaint(third.id, admin, key());
    await expect(
      resolveComplaint(third.id, admin, {
        verdict: "UPHELD",
        resolutionType: "REFUND_FULL",
        refundCents: 8000,
        reply: "尝试全额。",
        idempotencyKey: key(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const finalAvailability = await getComplaintRefundAvailability({ complaintId: "none", orderId: suite.paidOrderId });
    expect(finalAvailability.refundedCents).toBe(8000);
    expect(finalAvailability.reservableCents).toBe(0);
  });

  it("待入账退款不能确认结案；入账后才能确认并真正关闭", async () => {
    const suite = fxs();
    const complaint = await makeAnswerableComplaint(suite.paidOrderId);
    await resolveComplaint(complaint.id, admin, {
      verdict: "PARTLY_UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 2000,
      reply: "同意部分退款。",
      idempotencyKey: key(),
    });
    // PENDING refund: owner cannot confirm close yet.
    await expect(confirmComplaint(complaint.id, { id: suite.ownerId }, key())).rejects.toMatchObject({ code: "CONFLICT" });
    const stillAnswered = await prisma.complaint.findUniqueOrThrow({ where: { id: complaint.id } });
    expect(stillAnswered.status).toBe("ANSWERED");
    expect(stillAnswered.refundState).toBe("PENDING");

    // Execute credits, then confirm closes.
    const receipt = await executeSimulatedComplaintRefund({ complaintId: complaint.id, adminId: admin.id, idempotencyKey: key() });
    expect(receipt.refundCents).toBe(2000);
    expect(receipt.alreadyRefunded).toBe(false);
    const closed = await confirmComplaint(complaint.id, { id: suite.ownerId }, key());
    expect(closed.status).toBe("CLOSED");
    expect(closed.refundState).toBe("DONE");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } })).walletCents).toBe(2000);
  });

  it("auto-close skips answered with pending refund even past 72h", async () => {
    const suite = fxs();
    const complaint = await makeAnswerableComplaint(suite.paidOrderId);
    await resolveComplaint(complaint.id, admin, {
      verdict: "PARTLY_UPHELD",
      resolutionType: "REFUND_PARTIAL",
      refundCents: 1500,
      reply: "等待入账后处理。",
      idempotencyKey: key(),
    });
    // Backdate answeredAt beyond the 72h objection window.
    await prisma.complaint.update({ where: { id: complaint.id }, data: { answeredAt: new Date(Date.now() - 73 * 60 * 60 * 1000) } });
    const closedCount = await closeExpiredAnsweredComplaints(new Date());
    expect(closedCount).toBe(0);
    const after = await prisma.complaint.findUniqueOrThrow({ where: { id: complaint.id } });
    expect(after.status).toBe("ANSWERED");
    expect(after.refundState).toBe("PENDING");
  });

  it("并发付款保持幂等成功只记一次", async () => {
    const suite = fxs();
    // Fund the owner's wallet, then move its own order to a payable status.
    await prisma.user.update({ where: { id: suite.ownerId }, data: { walletCents: 10000 } });
    await prisma.order.update({ where: { id: suite.unpaidOrderId }, data: { status: "COMPLETED" } });

    const results = await Promise.allSettled([
      payOrderFromWallet({ orderId: suite.unpaidOrderId, actorId: suite.ownerId }),
      payOrderFromWallet({ orderId: suite.unpaidOrderId, actorId: suite.ownerId }),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason instanceof OrderError).toBe(false);
      } else {
        // Either the direct payer or the alreadyPaid duplicate is a success.
        expect(result.value.paid).toBe(true);
        expect(result.value.simulated).toBe(true);
      }
    }
    expect(await prisma.walletEntry.count({ where: { orderId: suite.unpaidOrderId, kind: "ORDER_PAYMENT" } })).toBe(1);
    const status = await getOrderPayment(suite.unpaidOrderId);
    expect(status.paid).toBe(true);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: suite.ownerId } })).walletCents).toBe(5000);
  });
});

// Kept imported so that any future expiry-based test can trigger the same sweep
// the domain uses, without silently relying on wall-clock timing here.
void closeExpiredAnsweredComplaints;
void THIRTY_ONE_DAYS_MS;
