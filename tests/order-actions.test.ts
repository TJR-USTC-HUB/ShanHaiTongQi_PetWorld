import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { executeOrderAction, getOrderActions, executeAdminOrderAction, canHideOrder, canRequestCancellation } from "@/server/orders/actions";
import { OrderError } from "@/server/orders/state-machine";

// Unique scope so parallel runs never collide; cleanup deletes only this fixture.
const scope = `oact-${randomUUID()}`;
const created: { orderIds: string[]; userIds: string[]; petIds: string[]; complaintIds: string[] } = { orderIds: [], userIds: [], petIds: [], complaintIds: [] };
let ownerId = "";
let sitterUserId = "";
let providerId = "";

async function makeUser(label: string) {
  const user = await prisma.user.create({ data: { displayName: `${scope}-${label}`, demoKey: `${scope}-${label}` } });
  created.userIds.push(user.id);
  return user.id;
}

async function makeOrder(status: "DRAFT" | "CONFIRMED" | "IN_PROGRESS" | "COMPLETED" = "DRAFT") {
  const pet = await prisma.pet.create({ data: { ownerId, slug: `${scope}-${randomUUID()}`, name: "测试宠物", species: "猫", profile: {}, publicPrefs: {} } });
  created.petIds.push(pet.id);
  const order = await prisma.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId,
      petId: pet.id,
      providerId,
      sitterId: sitterUserId,
      serviceType: "PET_HOME_VISIT",
      status,
      priceCents: 3000,
    },
  });
  created.orderIds.push(order.id);
  return order.id;
}

describe("canHideOrder predicate", () => {
  it("allows cancelled unpaid orders", () => {
    expect(canHideOrder({ status: "CANCELLED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: false, refundResolved: true })).toBe(true);
  });
  it("blocks answered-without-refund complaints via hasOpenComplaint", () => {
    expect(canHideOrder({ status: "COMPLETED", hasOpenComplaint: true, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: true, paidCents: 3000, refundedCents: 0 })).toBe(false);
  });
  it("blocks completed positive-amount unpaid", () => {
    expect(canHideOrder({ status: "COMPLETED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: false, refundResolved: true, paymentRequired: 3000 })).toBe(false);
  });
  it("blocks cancelled paid not-fully-refunded without decision", () => {
    expect(canHideOrder({ status: "CANCELLED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: false, paidCents: 3000, refundedCents: 1000 })).toBe(false);
  });
  it("allows paid order settled by full refund", () => {
    expect(canHideOrder({ status: "CANCELLED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: false, paidCents: 3000, refundedCents: 3000 })).toBe(true);
  });
  it("allows paid order settled by explicit decision", () => {
    expect(canHideOrder({ status: "CANCELLED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: false, paidCents: 3000, refundedCents: 0, financialDecisionClosed: true })).toBe(true);
  });
  it("blocks completed orders with open complaints", () => {
    expect(canHideOrder({ status: "COMPLETED", hasOpenComplaint: true, hasPendingRefund: false, hasPendingCancellation: false, paid: false, refundResolved: true })).toBe(false);
  });
  it("blocks paid cancelled orders until refund resolved", () => {
    expect(canHideOrder({ status: "CANCELLED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: false })).toBe(false);
  });
  it("blocks active statuses", () => {
    expect(canHideOrder({ status: "IN_PROGRESS", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: false, refundResolved: true })).toBe(false);
  });
  it("allows archived paid orders with resolved refund", () => {
    expect(canHideOrder({ status: "ARCHIVED", hasOpenComplaint: false, hasPendingRefund: false, hasPendingCancellation: false, paid: true, refundResolved: true })).toBe(true);
  });
  it("canRequestCancellation gates completed/archived", () => {
    expect(canRequestCancellation("PROVIDER_PENDING")).toBe(true);
    expect(canRequestCancellation("IN_PROGRESS")).toBe(true);
    expect(canRequestCancellation("COMPLETED")).toBe(false);
    expect(canRequestCancellation("ARCHIVED")).toBe(false);
  });
});

beforeAll(async () => {
  ownerId = await makeUser("owner");
  sitterUserId = await makeUser("sitter");
  const provider = await prisma.providerProfile.create({
    data: {
      userId: sitterUserId,
      type: "individual",
      serviceTypes: ["PET_HOME_VISIT"],
      species: ["猫"],
      districts: ["测试区"],
      priceText: "30",
      bio: "测试",
      status: "approved",
      isListed: true,
      demoFlag: false,
    },
  });
  providerId = provider.id;
});

afterAll(async () => {
  // Scoped cleanup only -- never truncate shared tables.
  await prisma.complaintMessage.deleteMany({ where: { complaint: { orderId: { in: created.orderIds } } } });
  await prisma.complaint.deleteMany({ where: { id: { in: created.complaintIds } } });
  await prisma.complaint.deleteMany({ where: { orderId: { in: created.orderIds } } });
  await prisma.walletEntry.deleteMany({ where: { orderId: { in: created.orderIds } } });
  await prisma.orderCancellationRequest.deleteMany({ where: { orderId: { in: created.orderIds } } });
  await prisma.orderViewPreference.deleteMany({ where: { orderId: { in: created.orderIds } } });
  await prisma.orderEventV13.deleteMany({ where: { orderId: { in: created.orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: created.orderIds } } });
  await prisma.pet.deleteMany({ where: { id: { in: created.petIds } } });
  await prisma.providerProfile.deleteMany({ where: { id: providerId } });
  await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
});

describe("executeOrderAction pre-acceptance cancellation", () => {
  it("immediately cancels a PROVIDER_PENDING order and records an event", async () => {
    const orderId = await makeOrder("DRAFT");
    await prisma.order.update({ where: { id: orderId }, data: { status: "PROVIDER_PENDING" } });
    const result = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "临时有事无法上门", idempotencyKey: `k-${randomUUID()}` });
    expect(result.kind).toBe("CANCELLATION");
    if (result.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    expect(result.orderStatus).toBe("CANCELLED");
    expect(result.mode).toBe("IMMEDIATE");
    expect(result.cancellation.status).toBe("APPROVED");
    const status = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    expect(status.status).toBe("CANCELLED");
    const cancelled = await prisma.orderEventV13.findFirst({ where: { orderId, eventType: "ORDER_CANCELLED" } });
    expect(cancelled).not.toBeNull();
    if (cancelled) {
      const payload = cancelled.payload as { reason?: string } | null;
      expect(payload?.reason).toBe("临时有事无法上门");
    }
  });

  it("rejects cancelling a COMPLETED order", async () => {
    const orderId = await makeOrder("COMPLETED");
    await expect(
      executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "x", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toBeInstanceOf(OrderError);
  });
});

describe("post-acceptance cancellation request flow", () => {
  it("creates a PENDING request and blocks self-decision", async () => {
    const orderId = await makeOrder("CONFIRMED");
    const request = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "计划变更", idempotencyKey: `k-${randomUUID()}` });
    expect(request.kind).toBe("CANCELLATION");
    if (request.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    expect(request.mode).toBe("REQUEST");
    expect(request.orderStatus).toBe("CONFIRMED");
    const requestId = request.cancellation.id;
    await expect(
      executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_APPROVE", requestId, reason: "自己审批", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toBeInstanceOf(OrderError);
    const view = await getOrderActions(orderId, sitterUserId);
    expect(view.permissions.CANCEL_APPROVE).toBe(true);
    expect(view.cancellations[0]?.status).toBe("PENDING");
  });

  it("blocks non-admin approval once work has started", async () => {
    const orderId = await makeOrder("IN_PROGRESS");
    const request = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "急事", idempotencyKey: `k-${randomUUID()}` });
    if (request.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    const requestId = request.cancellation.id;
    await prisma.visitV13.create({ data: { orderId, sitterId: sitterUserId, checkinAt: new Date() } });
    await expect(
      executeOrderAction({ orderId, actorId: sitterUserId, action: "CANCEL_APPROVE", requestId, reason: "同意", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("provider can decline with a reason", async () => {
    const orderId = await makeOrder("CONFIRMED");
    const request = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "请求", idempotencyKey: `k-${randomUUID()}` });
    if (request.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    const requestId = request.cancellation.id;
    const result = await executeOrderAction({ orderId, actorId: sitterUserId, action: "CANCEL_DECLINE", requestId, reason: "订单已安排", idempotencyKey: `k-${randomUUID()}` });
    if (result.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    expect(result.cancellation.status).toBe("DECLINED");
    const status = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    expect(status.status).toBe("CONFIRMED");
  });
});

describe("admin resolution", () => {
  it("SUPER admin can approve even after check-in; actor id is admin", async () => {
    const orderId = await makeOrder("IN_PROGRESS");
    const request = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "客服介入", idempotencyKey: `k-${randomUUID()}` });
    if (request.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    const requestId = request.cancellation.id;
    await prisma.visitV13.create({ data: { orderId, sitterId: sitterUserId, checkinAt: new Date() } });
    const adminId = `admin-${randomUUID()}`;
    const result = await executeAdminOrderAction({ orderId, adminId, action: "CANCEL_APPROVE", requestId, reason: "客服裁定同意", idempotencyKey: `k-${randomUUID()}` });
    expect(result.kind).toBe("CANCELLATION");
    if (result.kind !== "CANCELLATION") throw new Error("expected CANCELLATION result");
    expect(result.orderStatus).toBe("CANCELLED");
    expect(result.cancellation.status).toBe("APPROVED");
    expect(result.cancellation.decidedById).toBe(adminId);
    const updated = await prisma.orderCancellationRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(updated.decidedById).toBe(adminId);
    expect(updated.decidedByType).toBe("ADMIN");
    const events = await prisma.orderEventV13.findMany({ where: { orderId, eventType: { in: ["ORDER_CANCELLED", "ORDER_STATUS_CANCELLED"] } } });
    expect(events.every((event) => event.actorId === adminId)).toBe(true);
  });
});

async function addPaidEntry(orderId: string, amountCents: number) {
  const user = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { ownerId: true } });
  await prisma.walletEntry.create({
    data: {
      userId: user.ownerId,
      orderId,
      kind: "ORDER_PAYMENT",
      amountCents: -amountCents,
      balanceAfterCents: 0,
      idempotencyKey: `order-payment:${orderId}`,
      simulated: true,
    },
  });
}

async function addRefundEntry(orderId: string, complaintTag: string, amountCents: number) {
  const user = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { ownerId: true } });
  await prisma.walletEntry.create({
    data: {
      userId: user.ownerId,
      orderId,
      kind: `ORDER_REFUND:${complaintTag}`,
      amountCents,
      balanceAfterCents: 0,
      idempotencyKey: `complaint-refund:${complaintTag}`,
      simulated: true,
    },
  });
}

async function makeComplaintRow(orderId: string, status: "SUBMITTED" | "ANSWERED", opts: { refundState?: "NONE" | "PENDING" | "DONE"; resolutionType?: string | null; refundCents?: number } = {}) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { ownerId: true, sitterId: true } });
  const row = await prisma.complaint.create({
    data: {
      complaintNo: `CH-${randomUUID()}`,
      orderId,
      complainantUserId: order.ownerId,
      complainantRole: "OWNER",
      respondentUserId: order.sitterId ?? order.ownerId,
      category: "FEE_DISPUTE",
      description: "测试测试",
      mediaIds: [],
      requestedResolution: "测试",
      priority: "NORMAL",
      status,
      refundState: opts.refundState ?? "NONE",
      resolutionType: opts.resolutionType ?? null,
      refundCents: opts.refundCents ?? 0,
      answeredAt: status === "ANSWERED" ? new Date() : null,
      acceptDueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      createRequestId: `test-${randomUUID()}`,
    },
  });
  created.complaintIds.push(row.id);
  return row.id;
}

describe("personal visibility", () => {
  it("hides and restores a cancelled order", async () => {
    const orderId = await makeOrder("DRAFT");
    await prisma.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    const hidden = await executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` });
    expect(hidden.kind).toBe("VISIBILITY");
    if (hidden.kind !== "VISIBILITY") throw new Error("expected VISIBILITY result");
    expect(hidden.hidden).toBe(true);
    const restored = await executeOrderAction({ orderId, actorId: ownerId, action: "RESTORE", idempotencyKey: `k-${randomUUID()}` });
    expect(restored.kind).toBe("VISIBILITY");
    if (restored.kind !== "VISIBILITY") throw new Error("expected VISIBILITY result");
    expect(restored.hidden).toBe(false);
    expect(restored.alreadyRestored).toBe(false);
  });

  it("a viewer's own hide does not affect the other participant", async () => {
    const orderId = await makeOrder("COMPLETED");
    await addPaidEntry(orderId, 3000);
    await executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` });
    const providerView = await getOrderActions(orderId, sitterUserId);
    expect(providerView.hidden).toBe(false);
  });

  it("blocks HIDE on COMPLETED order with positive price that was never paid", async () => {
    const orderId = await makeOrder("COMPLETED");
    const view = await getOrderActions(orderId, ownerId);
    expect(view.permissions.HIDE).toBe(false);
    expect(view.denials.HIDE).toBeDefined();
    await expect(
      executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toBeInstanceOf(OrderError);
  });

  it("ANSWERED complaint without a refund still blocks HIDE until owner confirms", async () => {
    const orderId = await makeOrder("COMPLETED");
    await addPaidEntry(orderId, 3000);
    await makeComplaintRow(orderId, "ANSWERED", { refundState: "NONE", resolutionType: "EXPLAIN_ONLY" });
    const view = await getOrderActions(orderId, ownerId);
    expect(view.permissions.HIDE).toBe(false);
    await expect(
      executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toBeInstanceOf(OrderError);
  });

  it("allows HIDE after the complaint is closed by owner confirmation", async () => {
    const orderId = await makeOrder("COMPLETED");
    await addPaidEntry(orderId, 3000);
    const complaintId = await makeComplaintRow(orderId, "ANSWERED", { refundState: "NONE", resolutionType: "EXPLAIN_ONLY" });
    await prisma.complaint.update({ where: { id: complaintId }, data: { status: "CLOSED", closedAt: new Date() } });
    const view = await getOrderActions(orderId, ownerId);
    expect(view.permissions.HIDE).toBe(true);
    const hidden = await executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` });
    expect(hidden.kind).toBe("VISIBILITY");
  });

  it("blocks HIDE on CANCELLED paid order with no refund resolution", async () => {
    const orderId = await makeOrder("COMPLETED");
    await addPaidEntry(orderId, 3000);
    await prisma.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    const view = await getOrderActions(orderId, ownerId);
    expect(view.permissions.HIDE).toBe(false);
    await expect(
      executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` }),
    ).rejects.toBeInstanceOf(OrderError);
  });

  it("allows HIDE on CANCELLED paid order once the full refund is settled in the ledger", async () => {
    const orderId = await makeOrder("COMPLETED");
    await addPaidEntry(orderId, 3000);
    await addRefundEntry(orderId, `cmp-${randomUUID()}`, 3000);
    await prisma.order.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
    const view = await getOrderActions(orderId, ownerId);
    expect(view.permissions.HIDE).toBe(true);
    const hidden = await executeOrderAction({ orderId, actorId: ownerId, action: "HIDE", idempotencyKey: `k-${randomUUID()}` });
    expect(hidden.kind).toBe("VISIBILITY");
  });
});

describe("draft discard", () => {
  it("owner can discard a draft", async () => {
    const orderId = await makeOrder("DRAFT");
    const result = await executeOrderAction({ orderId, actorId: ownerId, action: "DISCARD_DRAFT", reason: "不想要了", idempotencyKey: `k-${randomUUID()}` });
    expect(result.kind).toBe("DISCARD_DRAFT");
    if (result.kind !== "DISCARD_DRAFT") throw new Error("expected DISCARD_DRAFT result");
    expect(result.orderStatus).toBe("CANCELLED");
  });
});
