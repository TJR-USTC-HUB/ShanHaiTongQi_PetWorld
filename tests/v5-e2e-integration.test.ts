import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { canonicalJson } from "@/server/privacy/redaction";
import { bindOrCreateZhihuUser } from "@/server/auth/zhihu-oauth";
import { GET as oauthStatus } from "@/app/api/auth/zhihu/status/route";
import { GET as oauthStart } from "@/app/api/auth/zhihu/start/route";
import { GET as listEntries, POST as createEntry } from "@/app/api/pets/[id]/care-entries/route";
import { POST as reviewEntry } from "@/app/api/pets/[id]/care-entries/[entryId]/review/route";
import { GET as listReminders, POST as createReminder } from "@/app/api/pets/[id]/reminders/route";
import { PATCH as updateReminder } from "@/app/api/pets/[id]/reminders/[reminderId]/route";
import { GET as careReview } from "@/app/api/pets/[id]/care-review/route";
import { GET as listConflicts } from "@/app/api/pets/[id]/conflicts/route";
import { POST as resolveConflict } from "@/app/api/pets/[id]/conflicts/[conflictId]/resolve/route";
import { POST as createSnapshot, DELETE as revokeSnapshot } from "@/app/api/orders/[id]/share-snapshots/route";
import { GET as activeSnapshot } from "@/app/api/orders/[id]/share-snapshots/active/route";
import { POST as careQa } from "@/app/api/pets/[id]/care-qa/route";

// 只替换 Next.js 请求上下文；鉴权、事务、幂等和所有 Prisma 查询均走真实实现。
const cookieContext = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => name === "petworld_session" && cookieContext.token
      ? { name, value: cookieContext.token } : undefined,
  }),
}));
vi.unmock("@/server/db");
vi.unmock("@/server/auth/session");
vi.unmock("@/lib/auth/guard");

type Envelope<T> = {
  ok: boolean;
  data: T;
  error: { code: string } | null;
  trace_id: string;
};

async function dataOf<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json() as Envelope<T>;
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.ok).toBe(true);
  expect(body.error).toBeNull();
  expect(body.trace_id).toBeTruthy();
  expect(response.headers.get("x-trace-id")).toBe(body.trace_id);
  return body.data;
}

async function errorOf(response: Response, status: number, code: string) {
  const body = await response.json() as Envelope<null>;
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.ok).toBe(false);
  expect(body.error?.code).toBe(code);
  expect(body.trace_id).toBeTruthy();
}

function request(path: string, method = "GET", body?: unknown, key?: string) {
  const headers = new Headers();
  if (body !== undefined) headers.set("content-type", "application/json");
  if (key) headers.set("Idempotency-Key", key);
  return new Request(`http://localhost${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function context<T extends Record<string, string>>(params: T) {
  return { params: Promise.resolve(params) };
}

// 显式要求测试库；未配置时失败，不静默跳过或退回日常数据库。
// 执行：DATABASE_URL_TEST=<PostgreSQL 测试库> vitest run tests/v5-e2e-integration.test.ts
describe.sequential("V5 Route Handler 全链路（真实 PostgreSQL）", () => {
  const runId = `v5-integration-${randomUUID()}`;
  const ownerA = `${runId}-owner-a`;
  const ownerB = `${runId}-owner-b`;
  const petA = `${runId}-pet-a`;
  const petB = `${runId}-pet-b`;
  const orderId = `${runId}-order`;
  const providerUserId = `${runId}-zhihu`;
  const tokenA = `${runId}-session-a`;
  const tokenB = `${runId}-session-b`;
  const phone = "13912345678";
  const gateCode = "826491#";
  const address = "上海市浦东新区测试路88号3栋1202室";
  const contact = "集成测试联系人";
  const sensitive = { address, phone, gateCode, contact };
  let databaseReady = false;
  const blockedFetch = vi.fn(() => { throw new Error("集成测试禁止外网请求"); });

  async function cleanup() {
    // OAuth 创建的 User ID 由真实实现生成，即便断言失败也按唯一 providerUserId 找回。
    const identity = await prisma.oAuthIdentity.findUnique({
      where: { provider_providerUserId: { provider: "ZHIHU", providerUserId } },
    });
    const userIds = [ownerA, ownerB, ...(identity ? [identity.userId] : [])];
    await prisma.$transaction(async (db) => {
      await db.shareSnapshot.deleteMany({ where: { orderId } });
      await db.order.deleteMany({ where: { id: orderId, ownerId: ownerA } });
      await db.conflictInbox.deleteMany({ where: { petId: { in: [petA, petB] } } });
      await db.reminder.deleteMany({ where: { petId: { in: [petA, petB] } } });
      // 先断开本用例的纠错自关联，避免依赖数据库的级联删除策略。
      await db.careEntry.updateMany({ where: { petId: { in: [petA, petB] } }, data: { supersedesId: null } });
      await db.careEntry.deleteMany({ where: { petId: { in: [petA, petB] } } });
      await db.pet.deleteMany({ where: { id: { in: [petA, petB] }, ownerId: { in: [ownerA, ownerB] } } });
      await db.idempotencyRecord.deleteMany({ where: { userId: { in: userIds } } });
      await db.session.deleteMany({ where: { userId: { in: userIds } } });
      await db.oAuthIdentity.deleteMany({ where: { provider: "ZHIHU", providerUserId } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
    });
  }

  beforeAll(async () => {
    if (process.env.VITEST !== "true" || !process.env.DATABASE_URL_TEST?.trim()) {
      throw new Error("必须配置 DATABASE_URL_TEST，由 @/server/db 在 Vitest 下连接 PostgreSQL 测试库");
    }
    if (process.env.NODE_ENV === "production") {
      throw new Error("严禁在生产环境运行带数据清理的集成测试");
    }
    const url = new URL(process.env.DATABASE_URL_TEST);
    if (!/(?:test|e2e)/.test(url.pathname.toLowerCase())) {
      throw new Error(`DATABASE_URL_TEST 库名必须包含 test 或 e2e（当前为 ${url.pathname}），防止误连业务库`);
    }
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("测试库必须使用 PostgreSQL");
    await prisma.$connect();
    databaseReady = true;
    await cleanup();
    await prisma.$transaction(async (db) => {
      await db.user.createMany({ data: [
        { id: ownerA, displayName: `${runId} 主人甲` },
        { id: ownerB, displayName: `${runId} 主人乙` },
      ] });
      await db.pet.createMany({ data: [
        { id: petA, ownerId: ownerA, slug: petA, name: "测试猫甲", species: "cat", profileVersion: 1,
          profile: { breed: "中华田园猫", ...sensitive, allergies: [], stressHistory: [] }, publicPrefs: {} },
        { id: petB, ownerId: ownerB, slug: petB, name: "测试猫乙", species: "cat", profileVersion: 1, profile: {}, publicPrefs: {} },
      ] });
      await db.session.createMany({ data: [
        { userId: ownerA, tokenHash: createHash("sha256").update(tokenA).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000) },
        { userId: ownerB, tokenHash: createHash("sha256").update(tokenB).digest("hex"), expiresAt: new Date(Date.now() + 3_600_000) },
      ] });
    });
  }, 30_000);

  beforeEach(() => {
    cookieContext.token = tokenA;
    blockedFetch.mockClear();
    vi.stubGlobal("fetch", blockedFetch);
  });

  afterEach(() => {
    cookieContext.token = undefined;
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    if (databaseReady) await cleanup();
    // prisma 是共享单例，不在此断开其他测试可能使用的连接。
  }, 30_000);

  it("未配置 OAuth 时关闭入口，临时配置后返回带 state Cookie 的授权跳转", async () => {
    const names = ["ZHIHU_OAUTH_APP_ID", "ZHIHU_OAUTH_APP_KEY", "ZHIHU_OAUTH_REDIRECT_URI"] as const;
    const previous = names.map((name) => process.env[name]);
    try {
      for (const name of names) delete process.env[name];
      expect(await dataOf<{ enabled: boolean }>(await oauthStatus())).toMatchObject({ enabled: false });
      await errorOf(await oauthStart(request("/api/auth/zhihu/start")), 503, "OAUTH_NOT_CONFIGURED");
      process.env.ZHIHU_OAUTH_APP_ID = "integration-test-app";
      process.env.ZHIHU_OAUTH_APP_KEY = "integration-test-key";
      process.env.ZHIHU_OAUTH_REDIRECT_URI = "https://pets.example/api/auth/zhihu/callback";
      const response = await oauthStart(request("/api/auth/zhihu/start"));
      expect(response.status).toBe(302);
      const cookie = response.headers.get("set-cookie") ?? "";
      expect(cookie).toContain("zhihu_oauth_state=");
      expect(cookie).toMatch(/HttpOnly/i);
      const state = new URL(response.headers.get("location")!).searchParams.get("state");
      expect(state).toMatch(/^[a-f0-9]{64}$/);
      expect(cookie).toContain(`zhihu_oauth_state=${state}`);
      expect(blockedFetch).not.toHaveBeenCalled();
    } finally {
      names.forEach((name, index) => {
        if (previous[index] === undefined) delete process.env[name];
        else process.env[name] = previous[index];
      });
    }
  });

  it("知乎身份真实落库，重复绑定复用同一 User", async () => {
    const profile = { id: providerUserId, displayName: `${runId} 知乎用户` };
    const first = await bindOrCreateZhihuUser(profile);
    const second = await bindOrCreateZhihuUser(profile);
    expect(second.id).toBe(first.id);
    const identity = await prisma.oAuthIdentity.findUniqueOrThrow({
      where: { provider_providerUserId: { provider: "ZHIHU", providerUserId } }, include: { user: true },
    });
    expect(identity.userId).toBe(first.id);
    expect(identity.user.displayName).toBe(profile.displayName);
    expect(await prisma.oAuthIdentity.count({ where: { provider: "ZHIHU", providerUserId } })).toBe(1);
    expect(await prisma.user.count({ where: { displayName: profile.displayName } })).toBe(1);
  });

  it("登录态隔离宠物，拒绝身份覆盖，照护记录幂等落库并以新行纠错", async () => {
    const path = `/api/pets/${petA}/care-entries`;
    const ctx = context({ id: petA });
    cookieContext.token = undefined;
    await errorOf(await listEntries(request(path), ctx), 401, "UNAUTHORIZED");
    cookieContext.token = tokenB;
    await errorOf(await listEntries(request(path), ctx), 403, "PET_FORBIDDEN");
    await errorOf(await createEntry(request(path, "POST", { type: "EXCRETION" }), ctx), 403, "PET_FORBIDDEN");
    expect(await dataOf<unknown[]>(await listEntries(request(`/api/pets/${petB}/care-entries`), context({ id: petB })))).toEqual([]);
    cookieContext.token = tokenA;
    await errorOf(await createEntry(request(path, "POST", { type: "EXCRETION", userId: ownerB }), ctx), 400, "IDENTITY_FIELD_FORBIDDEN");

    const key = `${runId}-entry`;
    const body = { type: "EXCRETION", value: "正常", occurredAt: new Date().toISOString(), shareable: true };
    const first = await dataOf<{ id: string }>(await createEntry(request(path, "POST", body, key), ctx), 201);
    const replay = await dataOf<{ id: string }>(await createEntry(request(path, "POST", body, key), ctx), 201);
    expect(replay).toEqual(first);
    await errorOf(await createEntry(request(path, "POST", { ...body, value: "偏软" }, key), ctx), 409, "IDEMPOTENCY_KEY_REUSED");
    expect(await prisma.careEntry.count({ where: { petId: petA } })).toBe(1);
    expect(await prisma.careEntry.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      petId: petA, type: "EXCRETION", value: "正常", createdBy: ownerA, reviewStatus: "CONFIRMED",
    });
    const cache = await prisma.idempotencyRecord.findUniqueOrThrow({ where: { userId_key: { userId: ownerA, key } } });
    expect(cache.statusCode).toBe(201);
    expect(cache.responseBody).toEqual(first);

    const correction = await dataOf<{ id: string }>(await reviewEntry(request(`${path}/${first.id}/review`, "POST", {
      action: "CORRECT", correction: { value: "偏软" },
    }, `${runId}-correct`), context({ id: petA, entryId: first.id })));
    expect(correction.id).not.toBe(first.id);
    expect(await prisma.careEntry.findUniqueOrThrow({ where: { id: correction.id } })).toMatchObject({
      supersedesId: first.id, petId: petA, value: "偏软", reviewStatus: "CONFIRMED", createdBy: ownerA,
    });
    expect((await prisma.careEntry.findUniqueOrThrow({ where: { id: first.id } })).reviewStatus).toBe("SUPERSEDED");
    expect(await prisma.careEntry.count({ where: { petId: petA } })).toBe(2);
  });

  it("跳过提醒不伪造照护记录，回顾保持积累中，采纳冲突递增档案版本", async () => {
    const ctx = context({ id: petA });
    const path = `/api/pets/${petA}/reminders`;
    const before = await prisma.careEntry.count({ where: { petId: petA } });
    const reminder = await dataOf<{ id: string }>(await createReminder(request(path, "POST", {
      title: "记录今天的饮水", dueAt: new Date(Date.now() + 3_600_000).toISOString(),
    }, `${runId}-reminder`), ctx), 201);
    expect(await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } })).toMatchObject({ petId: petA, status: "pending" });
    await dataOf(await updateReminder(request(`${path}/${reminder.id}`, "PATCH", { action: "SKIP" }, `${runId}-skip`), context({ id: petA, reminderId: reminder.id })));
    expect(await prisma.reminder.findUniqueOrThrow({ where: { id: reminder.id } })).toMatchObject({ status: "skipped", completedAt: null });
    expect(await prisma.careEntry.count({ where: { petId: petA } })).toBe(before);
    expect(await dataOf<{ id: string; status: string }[]>(await listReminders(request(path), ctx))).toContainEqual(expect.objectContaining({ id: reminder.id, status: "skipped" }));
    expect(await dataOf(await careReview(request(`/api/pets/${petA}/care-review?days=7`), ctx))).toMatchObject({ status: "accumulating" });

    expect((await prisma.pet.findUniqueOrThrow({ where: { id: petA } })).profileVersion).toBe(1);
    const conflict = await prisma.conflictInbox.create({ data: {
      petId: petA, kind: "PROFILE_FIELD", fieldKey: "weightKg", dedupeHash: `${runId}-weight`,
      currentValue: 4, proposedValue: 4.5, source: "integration-test", status: "OPEN",
    } });
    expect(await dataOf<{ id: string }[]>(await listConflicts(request(`/api/pets/${petA}/conflicts`), ctx))).toContainEqual(expect.objectContaining({ id: conflict.id }));
    const resolvePath = `/api/pets/${petA}/conflicts/${conflict.id}/resolve`;
    const resolveCtx = context({ id: petA, conflictId: conflict.id });
    await dataOf(await resolveConflict(request(resolvePath, "POST", { action: "ADOPT" }, `${runId}-adopt`), resolveCtx));
    expect(await prisma.pet.findUniqueOrThrow({ where: { id: petA } })).toMatchObject({ profileVersion: 2, profile: expect.objectContaining({ weightKg: 4.5 }) });
    expect(await prisma.conflictInbox.findUniqueOrThrow({ where: { id: conflict.id } })).toMatchObject({ status: "ADOPTED", resolvedBy: ownerA, resolvedAt: expect.any(Date) });
    await dataOf(await resolveConflict(request(resolvePath, "POST", { action: "ADOPT" }, `${runId}-adopt`), resolveCtx));
    expect((await prisma.pet.findUniqueOrThrow({ where: { id: petA } })).profileVersion).toBe(2);
    expect(await dataOf<unknown[]>(await listConflicts(request(`/api/pets/${petA}/conflicts`), ctx))).toEqual([]);
  });

  it("授权快照最小化并脱敏四元隐私，真实落库且撤销后不可读取", async () => {
    await prisma.order.create({ data: {
      id: orderId, source: "PLATFORM_MATCHED", ownerId: ownerA, sitterId: ownerB, petId: petA,
      status: "CONFIRMED", serviceAddressSnapshot: sensitive,
    } });
    // 在允许共享的自由文本中放入敏感值，确保不仅是忽略订单字段。
    const shared = await prisma.careEntry.create({ data: {
      petId: petA, type: "OTHER", value: `联系电话 ${phone}；门禁码 ${gateCode}；${address}`,
      note: contact, occurredAt: new Date(), createdBy: ownerA, source: "MANUAL", reviewStatus: "CONFIRMED", shareable: true,
    } });
    const path = `/api/orders/${orderId}/share-snapshots`;
    const ctx = context({ id: orderId });
    const snapshot = await dataOf<{ id: string; contentHash: string; payload: unknown }>(await createSnapshot(request(path, "POST", {}, `${runId}-share`), ctx), 201);
    expect(snapshot.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(snapshot.contentHash).toBe(createHash("sha256").update(canonicalJson(snapshot.payload)).digest("hex"));
    const persisted = await prisma.shareSnapshot.findUniqueOrThrow({ where: { id: snapshot.id } });
    expect(persisted).toMatchObject({ orderId, petId: petA, createdBy: ownerA, contentHash: snapshot.contentHash, revokedAt: null });
    expect(persisted.payload).toEqual(snapshot.payload);
    cookieContext.token = tokenB;
    const active = await dataOf<{ id: string; contentHash: string }>(await activeSnapshot(request(`${path}/active`), ctx));
    expect(active).toMatchObject({ id: snapshot.id, contentHash: snapshot.contentHash });
    for (const result of [snapshot, active, persisted.payload]) {
      const serialized = JSON.stringify(result);
      for (const value of Object.values(sensitive)) expect(serialized).not.toContain(value);
      expect(serialized).toContain("[REDACTED]");
    }
    expect((await prisma.careEntry.findUniqueOrThrow({ where: { id: shared.id } })).value).toContain(phone);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).serviceAddressSnapshot).toEqual(sensitive);
    cookieContext.token = tokenA;
    expect(await dataOf(await revokeSnapshot(request(path, "DELETE", undefined, `${runId}-revoke`), ctx))).toEqual({ revoked: 1 });
    expect((await prisma.shareSnapshot.findUniqueOrThrow({ where: { id: snapshot.id } })).revokedAt).toBeInstanceOf(Date);
    cookieContext.token = tokenB;
    await errorOf(await activeSnapshot(request(`${path}/active`), ctx), 404, "SNAPSHOT_NOT_FOUND");
  });

  it("误食百合抽搐由本地规则紧急拦截，带非诊断免责声明且不访问外网", async () => {
    const result = await dataOf<{ riskLevel: string; provider: string; mode: string; disclaimer: string; answer: string }>(
      await careQa(request(`/api/pets/${petA}/care-qa`, "POST", { question: "猫咪误食百合抽搐" }), context({ id: petA })),
    );
    expect(result).toMatchObject({ riskLevel: "EMERGENCY", provider: "local", mode: "rule" });
    expect(result.disclaimer).toContain("不构成执业兽医诊断或处方");
    expect(result.answer).toContain(result.disclaimer);
    expect(result.answer).toContain("立即联系");
    expect(blockedFetch).not.toHaveBeenCalled();
  });
});
