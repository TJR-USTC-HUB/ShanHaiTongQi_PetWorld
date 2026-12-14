import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminAuthError, requireAdmin } from "@/server/admin/auth";
import { GET as listPets } from "../pets/route";
import { DELETE as deletePet, GET as getPet, PATCH as patchPet } from "../pets/[id]/route";
import { GET as listUsers } from "../users/route";
import { PATCH as patchUser } from "../users/[id]/route";

const db = vi.hoisted(() => ({
  $transaction: vi.fn(), $executeRaw: vi.fn(),
  pet: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn(), delete: vi.fn() },
  user: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
  providerProfile: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  order: { count: vi.fn() },
  petPocketTwin: { upsert: vi.fn() }, petPocketAsset: { findMany: vi.fn() },
  oAuthIdentity: { findFirst: vi.fn(), count: vi.fn(), delete: vi.fn() },
  walletEntry: { create: vi.fn() }, adminActionLog: { findFirst: vi.fn(), create: vi.fn() },
}));
vi.mock("@/server/db", () => ({ prisma: db }));
vi.mock("@/server/admin/auth", async (original) => ({ ...await original<typeof import("@/server/admin/auth")>(), requireAdmin: vi.fn() }));
const context = { params: Promise.resolve({ id: "pet-1" }) };
const userContext = { params: Promise.resolve({ id: "user-1" }) };
const request = (body: unknown, key = "test-key-123") => new Request("http://localhost/api/admin/test", { method: "PATCH", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) });
let role: "SUPER" | "SUPPORT" | "REVIEWER";

beforeEach(() => {
  vi.resetAllMocks();
  role = "SUPER";
  vi.mocked(requireAdmin).mockImplementation(async (roles) => {
    if (role !== "SUPER" && roles && !roles.includes(role)) throw new AdminAuthError("FORBIDDEN", "无此权限", 403);
    return { id: "admin-1", username: "admin", displayName: "管理员", role, status: "ACTIVE" };
  });
  db.$transaction.mockImplementation(async (handler) => handler(db));
  db.$executeRaw.mockResolvedValue(1);
  db.adminActionLog.findFirst.mockResolvedValue(null);
  db.adminActionLog.create.mockImplementation(async ({ data }) => ({ id: "log-1", ...data }));
  db.pet.findUnique.mockResolvedValue({ id: "pet-1", name: "奶牛", ownerId: "user-1", species: "猫", profile: { coatColor: "黑白", retained: "保留" }, publicPrefs: { isPublic: false }, _count: { ordersV13: 0 } });
  db.user.findUnique.mockResolvedValue({ id: "user-1", displayName: "主人", phone: "13812345678", walletCents: 50000 });
});

describe("后台宠物与用户接口", () => {
  it.each([listPets, listUsers])("未登录时拒绝列表访问", async (handler) => {
    vi.mocked(requireAdmin).mockRejectedValueOnce(new AdminAuthError("UNAUTHORIZED", "请登录", 401));
    expect((await handler(new Request("http://localhost/api/admin/test"))).status).toBe(401);
    expect(db.pet.findMany).not.toHaveBeenCalled(); expect(db.user.findMany).not.toHaveBeenCalled();
  });
  it("审核员不能管理档案", async () => { role = "REVIEWER"; expect((await patchPet(request({ name: "新名" }), context)).status).toBe(403); expect(db.pet.update).not.toHaveBeenCalled(); });
  it("只有 SUPER 可以删除宠物", async () => { role = "SUPPORT"; expect((await deletePet(request({}), context)).status).toBe(403); expect(requireAdmin).toHaveBeenCalledWith(["SUPER"]); expect(db.pet.delete).not.toHaveBeenCalled(); });
  it("档案编辑保留其他 profile 字段并增加版本，事务内写审计", async () => {
    const response = await patchPet(request({ name: " 小牛 ", species: " 猫 ", birthApprox: "2024-01", profile: { coatColor: " 黑白 ", weight: 4.5, temperament: " 温顺 ", dietaryTaboo: [" 牛奶 "], careReminders: " 每日梳毛 " } }), context);
    expect(response.status).toBe(200);
    expect(db.pet.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: "小牛", species: "猫", birthApprox: "2024-01", profileVersion: { increment: 1 }, profile: { retained: "保留", coatColor: "黑白", weight: 4.5, temperament: "温顺", dietaryTaboo: ["牛奶"], careReminders: "每日梳毛", color: "黑白", personality: "温顺", taboos: ["牛奶"], careNotes: "每日梳毛" } }) }));
    expect(db.adminActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ adminId: "admin-1", action: "PET_UPDATE", targetId: "pet-1", detail: expect.objectContaining({ fields: expect.arrayContaining(["name", "profile"]), trace_id: expect.any(String) }) }) });
  });
  it("重置场景保留其他偏好，留念模式暂停提醒", async () => {
    expect((await patchPet(request({ pocketSceneUrl: null, mode: "KEEPSAKE" }), context)).status).toBe(200);
    expect(db.pet.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ publicPrefs: { isPublic: false, pocketSceneUrl: null, pocketSceneLabel: null } }) }));
    expect(db.petPocketTwin.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: { mode: "KEEPSAKE", keepsakeEnabledAt: expect.any(Date), remindersMuted: true } }));
  });
  it("拒绝场景脚本和未知编辑字段", async () => {
    expect((await patchPet(request({ pocketSceneUrl: "javascript:alert(1)" }), context)).status).toBe(400);
    expect((await patchPet(request({ ownerId: "other" }), context)).status).toBe(400);
    expect(db.pet.update).not.toHaveBeenCalled();
  });
  it("有订单的宠物不能级联删除履约记录", async () => {
    db.pet.findUnique.mockResolvedValueOnce({ id: "pet-1", _count: { ordersV13: 1 } });
    expect((await deletePet(request({}), context)).status).toBe(409);
    expect(db.pet.delete).not.toHaveBeenCalled();
  });
  it("SUPER 删除无订单宠物并留痕", async () => {
    expect((await deletePet(request({}), context)).status).toBe(200);
    expect(db.pet.delete).toHaveBeenCalledWith({ where: { id: "pet-1" } });
    expect(db.adminActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "PET_DELETE" }) });
  });
  it("不存在的档案返回 404", async () => { db.pet.findUnique.mockResolvedValueOnce(null); expect((await getPet(new Request("http://localhost"), context)).status).toBe(404); });
  it("列表搜索、模式与分页下推，主人手机号脱敏", async () => {
    db.pet.findMany.mockResolvedValueOnce([{ id: "pet-1", owner: { phone: "13812345678" }, publicPrefs: { pocketSceneUrl: "/scene.jpg", privateKey: "隐藏" } }]); db.pet.count.mockResolvedValueOnce(1);
    const response = await listPets(new Request("http://localhost/api/admin/pets?q=奶牛&mode=KEEPSAKE&page=2"));
    expect(response.status).toBe(200);
    expect(db.pet.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 20, take: 20, where: expect.objectContaining({ pocketTwin: { is: { mode: "KEEPSAKE" } }, OR: expect.arrayContaining([{ owner: { phone: { contains: "奶牛" } } }]) }) }));
    expect((await response.json()).data.pets[0]).toEqual({ id: "pet-1", owner: { phone: "138****5678" }, publicPrefs: { pocketSceneUrl: "/scene.jpg" } });
  });
  it("用户列表脱敏手机号并保留第三方绑定字段", async () => {
    db.user.findMany.mockResolvedValueOnce([{ id: "user-1", phone: "13812345678", oauthIdentities: [{ id: "oauth-1", provider: "ZHIHU", displayName: "历史绑定" }], walletCents: 50000 }]);
    db.user.count.mockResolvedValueOnce(1);
    db.providerProfile.findMany.mockResolvedValueOnce([{ userId: "user-1", status: "approved", isListed: true, businessName: "山野照护示例店" }]);
    const response = await listUsers(new Request("http://localhost/api/admin/users?q=主人"));
    const row = (await response.json()).data.users[0];
    expect(row.phone).toBe("138****5678");
    expect(row.identityRole).toBe("sitter");
    expect(row.providerSummary).toBe("山野照护示例店");
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ oauthIdentities: { select: { id: true, provider: true, displayName: true } } }) }));
  });
  it("applies user relation filters and count ordering before pagination", async () => {
    db.user.findMany.mockResolvedValueOnce([]);
    db.user.count.mockResolvedValueOnce(52);
    db.providerProfile.findMany.mockResolvedValueOnce([]);
    const response = await listUsers(new Request("http://localhost/api/admin/users?hasPets=yes&orderRole=none&page=2&pageSize=50&sortBy=pets&sortDir=asc"));
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ users: [], total: 52, page: 2, pageSize: 50 });
    const where = {
      pets: { some: {} },
      ownedOrdersV13: { none: {} },
      sitterOrdersV13: { none: {} },
    };
    expect(db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where, orderBy: [{ pets: { _count: "asc" } }, { id: "asc" }], skip: 50, take: 50,
    }));
    expect(db.user.count).toHaveBeenCalledWith({ where });
  });
  it("rejects unsupported page sizes and cross-domain sort keys before querying", async () => {
    expect((await listUsers(new Request("http://localhost/api/admin/users?pageSize=25"))).status).toBe(400);
    expect((await listPets(new Request("http://localhost/api/admin/pets?sortBy=walletCents"))).status).toBe(400);
    expect(db.user.findMany).not.toHaveBeenCalled();
    expect(db.pet.findMany).not.toHaveBeenCalled();
  });
  it("余额调整同步写模拟流水和审计，审计明细保存原因", async () => {
    const response = await patchUser(request({ displayName: " 新主人 ", walletDeltaCents: -1250, walletAdjustmentReason: " 客服补偿 " }), userContext);
    expect(response.status).toBe(200);
    expect(db.user.update).toHaveBeenCalledWith({ where: { id: "user-1" }, data: { displayName: "新主人", walletCents: 48750 } });
    expect(db.walletEntry.create).toHaveBeenCalledWith({ data: { userId: "user-1", kind: "ADMIN_ADJUSTMENT", amountCents: -1250, balanceAfterCents: 48750, idempotencyKey: "admin:admin-1:test-key-123", simulated: true } });
    expect(db.adminActionLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: "USER_UPDATE", targetId: "user-1", detail: expect.objectContaining({ walletAdjustmentReason: "客服补偿" }) }) });
  });
  it("重放相同请求不重复扣款，不同内容复用 key 返回 409", async () => {
    const first = await patchUser(request({ walletDeltaCents: 250, walletAdjustmentReason: "演示充值" }), userContext);
    const log = db.adminActionLog.create.mock.calls[0][0].data;
    db.adminActionLog.findFirst.mockResolvedValue(log);
    const replay = await patchUser(request({ walletDeltaCents: 250, walletAdjustmentReason: "演示充值" }), userContext);
    expect(await replay.json()).toEqual(await first.json());
    expect(db.walletEntry.create).toHaveBeenCalledTimes(1);
    expect((await patchUser(request({ walletDeltaCents: 251, walletAdjustmentReason: "演示充值" }), userContext)).status).toBe(409);
    expect(db.walletEntry.create).toHaveBeenCalledTimes(1);
  });
  it.each([-50001, 0.5, 2147483647])("拒绝越界或非整数余额 %s", async (walletDeltaCents) => {
    expect((await patchUser(request({ walletDeltaCents, walletAdjustmentReason: "演示充值" }), userContext)).status).toBe(400);
    expect(db.walletEntry.create).not.toHaveBeenCalled(); expect(db.user.update).not.toHaveBeenCalled();
  });
  it("缺少幂等键拒绝写入", async () => { const req = request({ displayName: "用户" }); req.headers.delete("idempotency-key"); expect((await patchUser(req, userContext)).status).toBe(400); expect(db.user.update).not.toHaveBeenCalled(); });
  it("解绑只允许指定用户自己的 OAuth 身份", async () => {
    db.oAuthIdentity.findFirst.mockResolvedValueOnce(null);
    expect((await patchUser(request({ unlinkOAuthId: "other-oauth" }), userContext)).status).toBe(404);
    expect(db.oAuthIdentity.findFirst).toHaveBeenCalledWith({ where: { id: "other-oauth", userId: "user-1" } }); expect(db.oAuthIdentity.delete).not.toHaveBeenCalled();
  });
  it("解绑第三方身份并留痕", async () => {
    db.oAuthIdentity.findFirst.mockResolvedValueOnce({ id: "oauth-1" });
    expect((await patchUser(request({ unlinkOAuthId: "oauth-1" }), userContext)).status).toBe(200);
    expect(db.oAuthIdentity.delete).toHaveBeenCalledWith({ where: { id: "oauth-1" } });
  });
  it("不能解绑没有手机用户的唯一登录身份", async () => {
    db.user.findUnique.mockResolvedValueOnce({ id: "user-1", phone: null, walletCents: 0 }); db.oAuthIdentity.findFirst.mockResolvedValueOnce({ id: "oauth-1" }); db.oAuthIdentity.count.mockResolvedValueOnce(1);
    expect((await patchUser(request({ unlinkOAuthId: "oauth-1" }), userContext)).status).toBe(409); expect(db.oAuthIdentity.delete).not.toHaveBeenCalled();
  });
  it("管理员可授予宠托师身份并创建可接单档案", async () => {
    db.providerProfile.findFirst.mockResolvedValueOnce(null);
    db.providerProfile.create.mockResolvedValueOnce({ id: "provider-new" });
    const response = await patchUser(request({ identityRole: "sitter" }), userContext);
    expect(response.status).toBe(200);
    expect(db.providerProfile.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ userId: "user-1", status: "approved", isListed: true, demoFlag: true }),
    }));
    expect(await response.json()).toMatchObject({ data: { identityRole: "sitter", providerProfileId: "provider-new", identityGranted: true } });
  });
  it("管理员改回仅主人时有进行中服务单则拒绝", async () => {
    db.order.count.mockResolvedValueOnce(1);
    expect((await patchUser(request({ identityRole: "owner" }), userContext)).status).toBe(409);
    expect(db.providerProfile.updateMany).not.toHaveBeenCalled();
  });
  it("管理员改回仅主人时停用服务者档案", async () => {
    db.order.count.mockResolvedValueOnce(0);
    db.providerProfile.updateMany.mockResolvedValueOnce({ count: 1 });
    const response = await patchUser(request({ identityRole: "owner" }), userContext);
    expect(response.status).toBe(200);
    expect(db.providerProfile.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: "user-1" },
      data: expect.objectContaining({ isListed: false, status: "suspended" }),
    }));
  });
});
