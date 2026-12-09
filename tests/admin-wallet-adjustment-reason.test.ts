import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuthError, requireAdmin } from "@/server/admin/auth";
import { PATCH as patchUser } from "../src/app/api/admin/users/[id]/route";

// Route-boundary mocked auth + prisma; mirrors existing admin pets-users fixtures.
const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $executeRaw: vi.fn(),
  user: { findUnique: vi.fn(), update: vi.fn() },
  oAuthIdentity: { findFirst: vi.fn(), count: vi.fn(), delete: vi.fn() },
  walletEntry: { create: vi.fn() },
  adminActionLog: { findFirst: vi.fn(), create: vi.fn() },
}));
vi.mock("@/server/db", () => ({ prisma: db }));
vi.mock("@/server/admin/auth", async (original) => ({ ...await original<typeof import("@/server/admin/auth")>(), requireAdmin: vi.fn() }));

const userContext = { params: Promise.resolve({ id: "user-1" }) };
const request = (body: unknown, key = "wallet-key-1234") => new Request("http://localhost/api/admin/users/user-1", { method: "PATCH", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireAdmin).mockResolvedValue({ id: "admin-1", username: "admin", displayName: "管理员", role: "SUPER", status: "ACTIVE" });
  db.$transaction.mockImplementation(async (handler) => handler(db));
  db.$executeRaw.mockResolvedValue(1);
  db.adminActionLog.findFirst.mockResolvedValue(null);
  db.adminActionLog.create.mockImplementation(async ({ data }) => ({ id: "log-1", ...data }));
  db.user.findUnique.mockResolvedValue({ id: "user-1", displayName: "主人", phone: "13812345678", walletCents: 50000 });
  db.user.update.mockResolvedValue({ id: "user-1" });
  db.walletEntry.create.mockResolvedValue({ id: "wallet-1" });
});

describe("钱包调整原因校验与幂等", () => {
  it("缺少原因时拒绝，余额与流水不变", async () => {
    const response = await patchUser(request({ walletDeltaCents: 250 }), userContext);
    expect(response.status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it("空白原因时拒绝，余额与流水不变", async () => {
    const response = await patchUser(request({ walletDeltaCents: -100, walletAdjustmentReason: "   " }), userContext);
    expect(response.status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it("原因过短时拒绝", async () => {
    const response = await patchUser(request({ walletDeltaCents: -100, walletAdjustmentReason: "ok" }), userContext);
    expect(response.status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled();
  });
  it("有效扣减写入流水与审计，审计明细保存去空白后的原因文本", async () => {
    const response = await patchUser(request({ walletDeltaCents: -1250, walletAdjustmentReason: "  客服补偿扣回  " }), userContext);
    expect(response.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { walletCents: 48750 } });
    expect(db.walletEntry.create).toHaveBeenCalledWith({ data: { userId: "user-1", kind: "ADMIN_ADJUSTMENT", amountCents: -1250, balanceAfterCents: 48750, idempotencyKey: "admin:admin-1:wallet-key-1234", simulated: true } });
    const audit = db.adminActionLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ adminId: "admin-1", action: "USER_UPDATE", targetId: "user-1" });
    expect(audit.detail.fields).toEqual(expect.arrayContaining(["walletDeltaCents", "walletAdjustmentReason"]));
    // The actual reason value (trimmed) must be persisted, not just the field name.
    expect(audit.detail.walletAdjustmentReason).toBe("客服补偿扣回");
  });
  it("有效充值写入流水，审计明细保存原因文本", async () => {
    const response = await patchUser(request({ walletDeltaCents: 3000, walletAdjustmentReason: "演示充值" }), userContext);
    expect(response.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { walletCents: 53000 } });
    expect(db.walletEntry.create).toHaveBeenCalledWith({ data: { userId: "user-1", kind: "ADMIN_ADJUSTMENT", amountCents: 3000, balanceAfterCents: 53000, idempotencyKey: "admin:admin-1:wallet-key-1234", simulated: true } });
    const audit = db.adminActionLog.create.mock.calls[0][0].data;
    expect(audit.detail.walletAdjustmentReason).toBe("演示充值");
  });
  it("相同幂等键重放只记一次流水并保留原因", async () => {
    const first = await patchUser(request({ walletDeltaCents: 500, walletAdjustmentReason: "演示充值" }), userContext);
    const log = db.adminActionLog.create.mock.calls[0][0].data;
    db.adminActionLog.findFirst.mockResolvedValue(log);
    const replay = await patchUser(request({ walletDeltaCents: 500, walletAdjustmentReason: "演示充值" }), userContext);
    expect(await replay.json()).toEqual(await first.json());
    expect(db.walletEntry.create).toHaveBeenCalledTimes(1);
    expect(db.user.update).toHaveBeenCalledTimes(1);
    expect(log.detail.walletAdjustmentReason).toBe("演示充值");
  });
  it("相同幂等键不同原因返回 409 且不重复扣款", async () => {
    await patchUser(request({ walletDeltaCents: 500, walletAdjustmentReason: "演示充值" }), userContext);
    const log = db.adminActionLog.create.mock.calls[0][0].data;
    db.adminActionLog.findFirst.mockResolvedValue(log);
    const conflict = await patchUser(request({ walletDeltaCents: 500, walletAdjustmentReason: "另一原因" }), userContext);
    expect(conflict.status).toBe(409);
    expect(db.walletEntry.create).toHaveBeenCalledTimes(1);
    expect(db.user.update).toHaveBeenCalledTimes(1);
  });
  it("余额越界时拒绝且无流水无余额变化", async () => {
    const response = await patchUser(request({ walletDeltaCents: 2147483647, walletAdjustmentReason: "测试上限" }), userContext);
    expect(response.status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled();
    expect(db.user.update).not.toHaveBeenCalled();
  });
  it("缺少幂等键时拒绝且无流水", async () => {
    const req = request({ walletDeltaCents: 100, walletAdjustmentReason: "演示充值" });
    req.headers.delete("idempotency-key");
    const response = await patchUser(req, userContext);
    expect(response.status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled();
  });
});
