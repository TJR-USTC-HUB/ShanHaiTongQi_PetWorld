import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { AuthError } from "@/server/auth/session";
import { requireCurrentUser } from "@/lib/auth/guard";
import { GET, POST } from "../[id]/pocket/[[...action]]/route";
import { POST as createPet } from "../route";
import { POCKET_PRESET_SCENES } from "@/server/pocket/scenes";

const db = vi.hoisted(() => ({ $transaction: vi.fn(), $executeRaw: vi.fn(), pet: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() }, managedRecordState: { findUnique: vi.fn(), findMany: vi.fn() }, petPocketTwin: { upsert: vi.fn() }, petPocketAsset: { create: vi.fn(), findMany: vi.fn() }, idempotencyRecord: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() } }));
vi.mock("@/server/db", () => ({ prisma: db }));
vi.mock("@/server/auth/session", async (original) => ({ ...await original<typeof import("@/server/auth/session")>(), requireCurrentUser: vi.fn() }));
// Other actions are outside this route test. Keep request-key validation real.
vi.mock("@/server/pocket/service", async () => {
  const { V5ApiError } = await import("@/lib/auth/guard");
  return { pocketState: vi.fn().mockResolvedValue({ initialized: false }), requireRequestKey: (req: Request) => { const key = req.headers.get("idempotency-key"); if (!key) throw new V5ApiError("IDEMPOTENCY_KEY_REQUIRED", "缺少幂等键", 400); return key; } };
});
vi.mock("@/server/pocket/interaction", () => ({ interactWithPocket: vi.fn() }));
vi.mock("@/server/pocket/stream", () => ({ pocketStream: vi.fn() }));
vi.mock("@/server/pocket/keepsake", () => ({ processKeepsakeRebuild: vi.fn() }));
const context = { params: Promise.resolve({ id: "pet-1", action: ["scene"] }) };
const jsonRequest = (body: unknown, key = "scene-key-123") => new Request("http://localhost/api/pets/pet-1/pocket/scene", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(body) });
function fileRequest(type: string, bytes: BlobPart, field = "file") { const form = new FormData(); form.set(field, new File([bytes], "scene.png", { type })); return new Request("http://localhost/api/pets/pet-1/pocket/scene", { method: "POST", headers: { "idempotency-key": "upload-key-123" }, body: form }); }

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requireCurrentUser).mockResolvedValue({ id: "owner-1" } as Awaited<ReturnType<typeof requireCurrentUser>>);
  db.$transaction.mockImplementation(async (handler) => handler(db)); db.$executeRaw.mockResolvedValue(1);
  db.pet.findUnique.mockResolvedValue({ id: "pet-1", ownerId: "owner-1", profile: {}, publicPrefs: { isPublic: false, retained: true } });
  db.idempotencyRecord.findUnique.mockResolvedValue(null); db.petPocketTwin.upsert.mockResolvedValue({ id: "twin-1" }); db.petPocketAsset.create.mockResolvedValue({ id: "asset-1" }); db.petPocketAsset.findMany.mockResolvedValue([{ id: "own-scene" }]);
});

describe("口袋换场景", () => {
  it("未登录返回 401", async () => { vi.mocked(requireCurrentUser).mockRejectedValueOnce(new AuthError("UNAUTHORIZED", "请登录")); expect((await POST(jsonRequest({ presetUrl: POCKET_PRESET_SCENES[0].url }), context)).status).toBe(401); expect(db.pet.update).not.toHaveBeenCalled(); });
  it("非主人不能更换场景", async () => { db.pet.findUnique.mockResolvedValueOnce({ ownerId: "other" }); expect((await POST(jsonRequest({ presetUrl: POCKET_PRESET_SCENES[0].url }), context)).status).toBe(403); expect(db.pet.update).not.toHaveBeenCalled(); });
  it("预设切换保留其他偏好并返回预设列表", async () => {
    const response = await POST(jsonRequest({ presetUrl: POCKET_PRESET_SCENES[0].url }), context);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ activeSceneUrl: POCKET_PRESET_SCENES[0].url, activeSceneLabel: "书桌午后", presetScenes: POCKET_PRESET_SCENES });
    expect(db.pet.update).toHaveBeenCalledWith({ where: { id: "pet-1" }, data: { publicPrefs: { isPublic: false, retained: true, pocketSceneUrl: POCKET_PRESET_SCENES[0].url, pocketSceneLabel: "书桌午后" } } });
  });
  it("状态查询包含当前场景与预设", async () => {
    db.pet.findUnique.mockResolvedValueOnce({ ownerId: "owner-1", publicPrefs: { pocketSceneUrl: "/saved.jpg", pocketSceneLabel: "已选场景" } });
    const response = await GET(new Request("http://localhost/api/pets/pet-1/pocket"), { params: Promise.resolve({ id: "pet-1" }) });
    expect((await response.json()).data).toMatchObject({ activeSceneUrl: "/saved.jpg", activeSceneLabel: "已选场景", presetScenes: POCKET_PRESET_SCENES });
  });
  it.each(["https://evil.example/scene.jpg", "//evil.example/scene.jpg", "/\\evil.example/a.jpg", "/%2fexample/a.jpg", "javascript:alert(1)", "/x.svg", "/a/../x.jpg"])("拒绝危险场景地址 %s", async (presetUrl) => { expect((await POST(jsonRequest({ presetUrl }), context)).status).toBe(400); expect(db.pet.update).not.toHaveBeenCalled(); });
  it("拒绝其他宠物的素材代理", async () => { expect((await POST(jsonRequest({ presetUrl: "/api/pets/other/pocket/assets/own-scene" }), context)).status).toBe(403); });
  it("允许当前宠物已有场景资产", async () => { expect((await POST(jsonRequest({ presetUrl: "/api/pets/pet-1/pocket/assets/own-scene", label: " 我的庭院 " }), context)).status).toBe(200); expect(db.petPocketAsset.findMany).toHaveBeenCalledWith({ where: { twin: { petId: "pet-1" }, kind: "STAGE_SCENE" }, select: { id: true } }); });
  it.each(["image/svg+xml", "text/html", "video/mp4"])("非法 MIME %s 被拦截", async (type) => { expect((await POST(fileRequest(type, "bad"), context)).status).toBe(400); expect(db.petPocketAsset.create).not.toHaveBeenCalled(); });
  it("超过 5MB 被拦截", async () => { expect((await POST(fileRequest("image/png", new Uint8Array(5 * 1024 * 1024 + 1)), context)).status).toBe(413); expect(db.petPocketAsset.create).not.toHaveBeenCalled(); });
  it("伪装为 PNG 的无效字节被拦截", async () => { expect((await POST(fileRequest("image/png", "not-an-image"), context)).status).toBe(400); expect(db.petPocketAsset.create).not.toHaveBeenCalled(); });
  it("缺少幂等键时拒绝写入", async () => { const req = jsonRequest({ presetUrl: "/x.jpg" }); req.headers.delete("idempotency-key"); expect((await POST(req, context)).status).toBe(400); expect(db.pet.update).not.toHaveBeenCalled(); });
  it("相同幂等键重放不重复写入，不同内容返回 409", async () => {
    const first = await POST(jsonRequest({ presetUrl: "/x.jpg" }), context);
    db.idempotencyRecord.findUnique.mockResolvedValue({ ...db.idempotencyRecord.create.mock.calls[0][0].data });
    const replay = await POST(jsonRequest({ presetUrl: "/x.jpg" }), context);
    expect((await replay.json()).data).toEqual((await first.json()).data); expect(db.pet.update).toHaveBeenCalledTimes(1);
    expect((await POST(jsonRequest({ presetUrl: "/other.jpg" }), context)).status).toBe(409);
  });
  it("手动建档规范保存核心档案", async () => {
    db.pet.create.mockImplementation(async ({ data }) => ({ id: "new-pet", ...data }));
    const response = await createPet(new NextRequest("http://localhost/api/pets", { method: "POST", body: JSON.stringify({ name: " 奶牛 ", species: " 猫 ", birthApprox: " 2024-02 ", profile: { coatColor: " 黑白 ", weight: 4.2, temperament: " 温顺 ", dietaryTaboo: [" 牛奶 "], careReminders: " 每日梳毛 " } }) }));
    expect(response.status).toBe(201);
    // 档案同时写入规范字段与手机端历史字段名：旧页面读 color/personality/taboos/careNotes 时不能丢值，
    // 新页面读 coatColor/temperament/dietaryTaboo/careReminders 时值一致。
    expect(db.pet.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      ownerId: "owner-1", name: "奶牛", species: "猫", birthApprox: "2024-02",
      profile: expect.objectContaining({
        coatColor: "黑白", weight: 4.2, temperament: "温顺", dietaryTaboo: ["牛奶"], careReminders: "每日梳毛",
        color: "黑白", personality: "温顺", taboos: ["牛奶"], careNotes: "每日梳毛",
      }),
    }) });
  });
});
