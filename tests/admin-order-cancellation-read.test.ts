import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db";
import { AdminRole } from "@/server/admin/auth";
import { executeAdminOrderAction, executeOrderAction } from "@/server/orders/actions";

// Mock the admin auth boundary only; Prisma is the real database. The route must
// derive canDecide from the verified admin role, never the request body.
const requireAdmin = vi.fn();
vi.mock("@/server/admin/auth", async () => {
  const actual = await vi.importActual<typeof import("@/server/admin/auth")>("@/server/admin/auth");
  return { ...actual, requireAdmin: (...args: Parameters<typeof requireAdmin>) => requireAdmin(...args) };
});

const { GET } = await import("@/app/api/admin/orders/[id]/actions/route");

const scope = `admin-cancel-${randomUUID()}`;
const created: { orderIds: string[]; userIds: string[]; petIds: string[] } = { orderIds: [], userIds: [], petIds: [] };
let ownerId = "";
let sitterUserId = "";
let providerId = "";

async function makeUser(label: string) {
  const user = await prisma.user.create({ data: { displayName: `${scope}-${label}`, demoKey: `${scope}-${label}` } });
  created.userIds.push(user.id);
  return user.id;
}

async function makeOrder(status: "CONFIRMED" | "IN_PROGRESS" = "CONFIRMED") {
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

async function makePendingRequest(orderId: string) {
  const result = await executeOrderAction({ orderId, actorId: ownerId, action: "CANCEL_REQUEST", reason: "计划变更", idempotencyKey: `k-${randomUUID()}` });
  if (result.kind !== "CANCELLATION") throw new Error("expected CANCELLATION");
  return result.cancellation.id;
}

function callGet(orderId: string) {
  const req = new Request(`http://localhost/api/admin/orders/${orderId}/actions`, { method: "GET" });
  return GET(req, { params: Promise.resolve({ id: orderId }) });
}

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

beforeEach(() => {
  requireAdmin.mockReset();
});

afterAll(async () => {
  await prisma.complaintMessage.deleteMany({ where: { complaint: { orderId: { in: created.orderIds } } } });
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

describe("GET admin cancellation read", () => {
  it("rejects unauthenticated callers with 401", async () => {
    const { AdminAuthError } = await import("@/server/admin/auth");
    requireAdmin.mockRejectedValueOnce(new AdminAuthError("UNAUTHORIZED", "请先登录人工后台", 401));
    const orderId = await makeOrder();
    const res = await callGet(orderId);
    expect(res.status).toBe(401);
  });

  it("SUPPORT admin can read and sees canDecide=false on a pending request", async () => {
    requireAdmin.mockResolvedValueOnce({ id: `admin-${randomUUID()}`, username: "support", displayName: "客服", role: AdminRole.SUPPORT, status: "ACTIVE" });
    const orderId = await makeOrder();
    await makePendingRequest(orderId);
    const res = await callGet(orderId);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { data: { canDecide: boolean; pendingRequestId: string | null; cancellations: Array<{ status: string }> } };
    expect(body.data.canDecide).toBe(false);
    expect(body.data.pendingRequestId).not.toBeNull();
    expect(body.data.cancellations.some((c) => c.status === "PENDING")).toBe(true);
  });

  it("SUPER admin sees canDecide=true and the safe projection excludes sensitive fields", async () => {
    requireAdmin.mockResolvedValueOnce({ id: `admin-${randomUUID()}`, username: "super", displayName: "总管", role: AdminRole.SUPER, status: "ACTIVE" });
    const orderId = await makeOrder();
    await makePendingRequest(orderId);
    const res = await callGet(orderId);
    const body = (await res.json()) as { data: Record<string, unknown> & { canDecide: boolean; cancellations: Array<Record<string, unknown>> } };
    expect(body.data.canDecide).toBe(true);
    expect(body.data).not.toHaveProperty("ownerId");
    expect(body.data).not.toHaveProperty("addressRef");
    const request = body.data.cancellations[0];
    expect(request).toBeDefined();
    expect(request).toHaveProperty("requestedById");
    expect(request).toHaveProperty("reason");
    expect(request).toHaveProperty("decisionReason");
    expect(request).not.toHaveProperty("idempotencyKey");
    expect(request).not.toHaveProperty("orderId");
  });

  it("reflects decided requests and history after a SUPER decision", async () => {
    requireAdmin.mockResolvedValueOnce({ id: `admin-${randomUUID()}`, username: "super", displayName: "总管", role: AdminRole.SUPER, status: "ACTIVE" });
    const orderId = await makeOrder();
    const requestId = await makePendingRequest(orderId);
    const adminId = `admin-${randomUUID()}`;
    await executeAdminOrderAction({ orderId, adminId, action: "CANCEL_DECLINE", requestId, reason: "订单已安排", idempotencyKey: `k-${randomUUID()}` });
    const res = await callGet(orderId);
    const body = (await res.json()) as { data: { canDecide: boolean; pendingRequestId: string | null; cancellations: Array<{ id: string; status: string; decidedById: string | null; decisionReason: string | null }> } };
    expect(body.data.canDecide).toBe(false);
    expect(body.data.pendingRequestId).toBeNull();
    const row = body.data.cancellations.find((c) => c.id === requestId);
    expect(row?.status).toBe("DECLINED");
    expect(row?.decidedById).toBe(adminId);
    expect(row?.decisionReason).toBe("订单已安排");
  });

  it("returns 404 for a missing order", async () => {
    requireAdmin.mockResolvedValueOnce({ id: `admin-${randomUUID()}`, username: "super", displayName: "总管", role: AdminRole.SUPER, status: "ACTIVE" });
    const res = await callGet(`missing-${randomUUID()}`);
    expect(res.status).toBe(404);
  });
});
