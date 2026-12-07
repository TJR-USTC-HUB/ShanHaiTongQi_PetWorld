import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as callback } from "@/app/api/auth/zhihu/callback/route";
import { GET as start } from "@/app/api/auth/zhihu/start/route";
import { GET as status } from "@/app/api/auth/zhihu/status/route";
import { assertNoIdentityOverride, assertOrderParticipant, assertOwner, v5JsonError } from "@/lib/auth/guard";
import { readZhihuUserData } from "@/server/auth/zhihu-api";
import {
  buildZhihuAuthorizeUrl,
  exchangeZhihuCodeForProfile,
  exchangeZhihuCodeForToken,
  fetchZhihuOfficialProfile,
  isZhihuOAuthConfigured,
} from "@/server/auth/zhihu-oauth";
import { prisma } from "@/server/db";
import { runIdempotent } from "@/server/idempotency";
import { buildShareSnapshotPayload, redactSensitivePayload } from "@/server/privacy/redaction";
import { createSession, getCurrentUser, requireCurrentUser } from "@/server/auth/session";

vi.mock("@/server/auth/session", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/server/auth/session")>(),
  getCurrentUser: vi.fn(async () => ({ id: "test-user" })),
  requireCurrentUser: vi.fn(async () => ({ id: "test-user" })),
  createSession: vi.fn(async () => ({ token: "new-session-token", expiresAt: new Date(Date.now() + 86400_000) })),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "test-session" }) }) }));

vi.mock("@/server/db", () => ({
  prisma: {
    pet: { findUnique: vi.fn() },
    order: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function configureOAuth() {
  vi.mocked(getCurrentUser).mockResolvedValue({ id: "test-user" } as Awaited<ReturnType<typeof getCurrentUser>>);
  vi.mocked(requireCurrentUser).mockResolvedValue({ id: "test-user" } as Awaited<ReturnType<typeof requireCurrentUser>>);
  vi.mocked(createSession).mockResolvedValue({ token: "new-session-token", expiresAt: new Date(Date.now() + 86400_000) });
  vi.stubEnv("APP_URL", "https://pets.example/");
  vi.stubEnv("ZHIHU_OAUTH_APP_ID", "test-client");
  vi.stubEnv("ZHIHU_OAUTH_APP_KEY", "test-secret");
  vi.stubEnv("ZHIHU_OAUTH_REDIRECT_URI", "");
  vi.stubEnv("ZHIHU_OAUTH_AUTHORIZE_URL", "");
  vi.stubEnv("ZHIHU_OAUTH_TOKEN_URL", "");
  vi.stubEnv("ZHIHU_OAUTH_USERINFO_URL", "");
}

describe("知乎 OAuth", () => {
  it("未配置时关闭入口，状态接口只公开布尔标志", async () => {
    configureOAuth();
    vi.stubEnv("ZHIHU_OAUTH_APP_KEY", "");
    const response = await start(new Request("https://pets.example/api/auth/zhihu/start"));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code: "OAUTH_NOT_CONFIGURED" } });

    vi.stubEnv("ZHIHU_OAUTH_APP_KEY", "test-secret");
    vi.stubEnv("ZHIHU_OAUTH_REDIRECT_URI", "https://pets.example/api/auth/zhihu/callback");
    const statusResponse = await status();
    const body = await statusResponse.json();
    expect(body.data).toEqual({ enabled: true, loginEnabled: true, redirectUriConfigured: true });
    expect(JSON.stringify(body)).not.toContain("test-secret");
  });

  it("授权地址和 Cookie 使用同一个随机 state，回调拒绝缺失或不匹配的 state", async () => {
    configureOAuth();
    const response = await start(new Request("https://pets.example/api/auth/zhihu/start"));
    expect(response.status).toBe(302);
    const state = new URL(response.headers.get("location") ?? "").searchParams.get("state");
    expect(state).toMatch(/^[a-f0-9]{64}$/);
    expect(response.headers.get("set-cookie")).toContain(`zhihu_oauth_state=${state}`);
    expect(response.headers.get("set-cookie")).toMatch(/Max-Age=600.*Secure.*HttpOnly.*SameSite=lax/i);

    for (const query of ["", `&state=${state === "a".repeat(64) ? "b".repeat(64) : "a".repeat(64)}`]) {
      const request = new NextRequest(`https://pets.example/api/auth/zhihu/callback?authorization_code=auth-code${query}`, {
        headers: { cookie: `zhihu_oauth_state=${state}` },
      });
      const rejected = await callback(request);
      expect(rejected.status).toBe(400);
      await expect(rejected.json()).resolves.toMatchObject({ error: { code: "INVALID_OAUTH_STATE" } });
    }
  });

  it.each(["", "http://pets.example", "https://localhost", "https://pets.localhost", "https://127.0.0.1", "https://192.168.1.1", "https://[::1]", "https://pets.internal"])(
    "拒绝未配置或非公网 HTTPS 的回调基址 %s",
    async (appUrl) => {
      configureOAuth();
      vi.stubEnv("APP_URL", appUrl);
      expect(isZhihuOAuthConfigured()).toBe(false);
      expect(() => buildZhihuAuthorizeUrl("state")).toThrow(expect.objectContaining({ code: "OAUTH_NOT_CONFIGURED" }));
      const fetcher = vi.fn<typeof fetch>();
      await expect(exchangeZhihuCodeForToken("auth-code", fetcher)).rejects.toMatchObject({ code: "OAUTH_NOT_CONFIGURED" });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("生成完整的授权参数且不包含应用密钥", () => {
    configureOAuth();
    const url = new URL(buildZhihuAuthorizeUrl("test + state"));
    expect(url.origin + url.pathname).toBe("https://openapi.zhihu.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      app_id: "test-client",
      redirect_uri: "https://pets.example/api/auth/zhihu/callback",
      response_type: "code",
      state: "test + state",
    });
    expect(url.href).not.toContain("test-secret");
  });

  const tokenPayload = { access_token: "test-token", expires_in: 3600 };
  it.each([
    { body: tokenPayload },
    { body: { Code: 20000, Data: tokenPayload } },
    { body: { code: 20000, data: tokenPayload } },
  ])("按官方表单换取令牌并解析成功响应 %#", async ({ body }) => {
    configureOAuth();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
    await expect(exchangeZhihuCodeForToken("auth-code", fetcher)).resolves.toEqual({ accessToken: "test-token", expiresIn: 3600 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith("https://openapi.zhihu.com/access_token", expect.objectContaining({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      redirect: "error",
    }));
    expect(Object.fromEntries(fetcher.mock.calls[0][1]?.body as URLSearchParams)).toEqual({
      app_id: "test-client",
      app_key: "test-secret",
      code: "auth-code",
      redirect_uri: "https://pets.example/api/auth/zhihu/callback",
      grant_type: "authorization_code",
    });
  });

  it.each(["", "http://openapi.zhihu.com/profile", "https://openapi.zhihu.com.example/profile"])(
    "缺少可信用户资料接口时安全失败 %s",
    async (url) => {
      configureOAuth();
      vi.stubEnv("ZHIHU_OAUTH_USERINFO_URL", url);
      const fetcher = vi.fn<typeof fetch>();
      await expect(exchangeZhihuCodeForProfile("auth-code", fetcher)).rejects.toMatchObject({ code: "PROFILE_UNAVAILABLE" });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("只有显式配置的官方资料接口返回稳定标识时才返回资料", async () => {
    configureOAuth();
    const profileUrl = "https://openapi.zhihu.com/test-profile";
    vi.stubEnv("ZHIHU_OAUTH_USERINFO_URL", profileUrl);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(tokenPayload))
      .mockResolvedValueOnce(Response.json({ id: "zh-123", name: "雪球" }));
    await expect(exchangeZhihuCodeForProfile("auth-code", fetcher)).resolves.toMatchObject({ id: "zh-123", displayName: "雪球" });
    expect(fetcher).toHaveBeenNthCalledWith(2, profileUrl, expect.objectContaining({
      headers: { Authorization: "Bearer test-token" },
      redirect: "error",
    }));
  });

  it("fetchZhihuOfficialProfile 使用官方三头请求 https://openapi.zhihu.com/user 并解析真实昵称与头像", async () => {
    configureOAuth();
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-access-secret");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        Code: 0,
        Data: {
          name: "LHL",
          url: "https://www.zhihu.com/people/lhl-real-token",
          avatar_url: "https://picx.zhimg.com/v2-avatar.jpg",
        },
      }),
    );
    const profile = await fetchZhihuOfficialProfile("oauth-tok-123", fetcher);
    expect(profile).toEqual({
      id: "lhl-real-token",
      displayName: "LHL",
      avatarUrl: "https://picx.zhimg.com/v2-avatar.jpg",
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://openapi.zhihu.com/user",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-secret",
          "X-OAuth-Token": "oauth-tok-123",
        }),
      }),
    );
  });

  it("fetchZhihuOfficialProfile 拒绝仅含昵称无唯一 ID 或业务错误码的响应，防止同名用户串号", async () => {
    configureOAuth();
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-access-secret");
    const fetcherNoId = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ Code: 0, Data: { name: "重名用户" } }))
      .mockResolvedValueOnce(Response.json({ Code: 0, Data: { Items: [] } }));
    await expect(fetchZhihuOfficialProfile("tok-a", fetcherNoId)).resolves.toBeNull();

    const fetcherBizErr = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ Code: 40001, Data: { id: "err-id", name: "错误体" } }))
      .mockResolvedValueOnce(Response.json({ Code: 0, Data: { Items: [] } }));
    await expect(fetchZhihuOfficialProfile("tok-b", fetcherBizErr)).resolves.toBeNull();
  });

  it("上游失败时不返回原始接口响应", async () => {
    configureOAuth();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: "private" }, { status: 401 }));
    await expect(exchangeZhihuCodeForToken("auth-code", fetcher)).rejects.toMatchObject({
      code: "OAUTH_EXCHANGE_FAILED", httpStatus: 502,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("知乎用户数据接口", () => {
  it("同时使用调用方凭证和用户令牌，并过滤上游回显的凭据", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-secret");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      Code: 20000,
      Message: "test-secret",
      Data: { Items: [{ Title: "雪球", Summary: "回显 test-token", access_token: "test-token" }] },
      Authorization: "[REDACTED]",
    }));
    const before = Math.floor(Date.now() / 1000);
    await expect(readZhihuUserData("test-token", "contents", undefined, fetcher)).resolves.toEqual({
      Code: 20000, Message: "请求成功", Data: { Items: [{ Title: "雪球" }] },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [requestUrl, init] = fetcher.mock.calls[0];
    const url = new URL(String(requestUrl));
    expect(url.origin + url.pathname).toBe("https://developer.zhihu.com/api/v1/user/contents");
    expect(Object.fromEntries(url.searchParams)).toEqual({ Limit: "1", ContentType: "all" });
    expect(init).toMatchObject({ method: "GET", redirect: "error" });
    const headers = new Headers(init?.headers);
    expect(headers.get("Authorization")).toBe("Bearer test-secret");
    expect(headers.get("X-OAuth-Token")).toBe("test-token");
    expect(headers.get("Content-Type")).toBe("application/json");
    const timestamp = headers.get("X-Request-Timestamp");
    expect(timestamp).toMatch(/^\d+$/);
    expect(Number(timestamp)).toBeGreaterThanOrEqual(before);
    expect(Number(timestamp)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  it("缺少用户令牌时拒绝请求", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-secret");
    const fetcher = vi.fn<typeof fetch>();
    await expect(readZhihuUserData("", "followees", undefined, fetcher)).rejects.toMatchObject({ code: "ZHIHU_OAUTH_REQUIRED" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("检查收藏夹标识及分页范围，并保留合法的 Int64 字符串", async () => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-secret");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 0, Data: { Items: [] } }));
    await expect(readZhihuUserData("test-token", "favlist_contents", {}, fetcher)).rejects.toMatchObject({ code: "INVALID_ZHIHU_OPTIONS" });
    await expect(readZhihuUserData("test-token", "favlist_contents", { favlistUrlToken: "-1" }, fetcher)).rejects.toMatchObject({ code: "INVALID_ZHIHU_OPTIONS" });
    await expect(readZhihuUserData("test-token", "followees", { limit: 51 }, fetcher)).rejects.toMatchObject({ code: "INVALID_ZHIHU_OPTIONS" });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(readZhihuUserData("test-token", "favlist_contents", {
      favlistUrlToken: "9223372036854775807", offset: "001", limit: 50,
    }, fetcher)).resolves.toMatchObject({ Code: 0 });
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ FavlistUrlToken: "9223372036854775807", Offset: "001", Limit: "50" });
  });

  it.each([401, 200])("将 HTTP 或业务失败统一成应用错误 %s", async (httpStatus) => {
    vi.stubEnv("ZHIHU_ACCESS_SECRET", "test-secret");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ Code: 20001, Message: "test-secret", Data: {} }, { status: httpStatus }));
    await expect(readZhihuUserData("test-token", "collections", undefined, fetcher)).rejects.toMatchObject({
      code: "ZHIHU_API_REQUEST_FAILED",
      message: "暂时无法读取知乎数据，请稍后重试或重新授权",
      httpStatus: 502,
    });
  });
});

describe("脱敏与授权快照", () => {
  const source = {
    address: "地址",
    entries: [{ door_code: "1234", contactPhone: "13800000000" }],
    contact: { name: "测试", phone: "13800000000", gateCode: "5678" },
  };

  it("默认遮盖全部四类敏感字段，且不修改原始对象", () => {
    expect(redactSensitivePayload(source)).toEqual({
      address: "[REDACTED]",
      entries: [{ door_code: "[REDACTED]", contactPhone: "[REDACTED]" }],
      contact: "[REDACTED]",
    });
    expect(source.entries[0].door_code).toBe("1234");
  });

  it("按四个独立选项放行，联系人对象仍执行递归规则", () => {
    expect(redactSensitivePayload(source, { allowAddress: true }).address).toBe("地址");
    expect(redactSensitivePayload(source, { allowGateCode: true }).entries[0]).toEqual({
      door_code: "1234", contactPhone: "[REDACTED]",
    });
    expect(redactSensitivePayload(source, { allowPhone: true }).entries[0]).toEqual({
      door_code: "[REDACTED]", contactPhone: "13800000000",
    });
    expect(redactSensitivePayload(source, { allowContact: true }).contact).toEqual({
      name: "测试", phone: "[REDACTED]", gateCode: "[REDACTED]",
    });
    expect(redactSensitivePayload(source, {
      allowAddress: true, allowGateCode: true, allowPhone: true, allowContact: true,
    })).toEqual(source);
  });

  it("只纳入已确认且可分享的照护记录，并生成稳定的 SHA-256", () => {
    const pet = { name: "雪球", species: "猫", profile: { breed: "英短", address: "私有地址" } };
    const entry = { type: "weight", value: "4", unit: "kg", occurredAt: new Date(0), shareable: true, reviewStatus: "CONFIRMED" } as const;
    const result = buildShareSnapshotPayload(pet, [
      entry, { ...entry, shareable: false }, { ...entry, reviewStatus: "DRAFT" },
    ]);
    expect(result.payload).not.toHaveProperty("address");
    expect(result.payload.careEntries).toEqual([{ type: "weight", value: "4", unit: "kg", occurredAt: new Date(0).toISOString() }]);
    expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.contentHash).toBe(buildShareSnapshotPayload(pet, [entry]).contentHash);
  });
});

describe("统一身份检查", () => {
  it.each(["userId", "ownerId", "createdBy"])("拦截请求体和 query 中的 %s", (key) => {
    for (const input of [{ items: [{ [key]: null }] }, new URLSearchParams([[key, ""]])]) {
      expect(() => assertNoIdentityOverride(input)).toThrow(expect.objectContaining({
        code: "IDENTITY_FIELD_FORBIDDEN", httpStatus: 400,
      }));
    }
    expect(() => assertNoIdentityOverride({ petId: "pet" })).not.toThrow();
  });

  it("为缺失宠物和他人宠物返回同一个 403 信封", async () => {
    const lookup = vi.mocked(prisma.pet.findUnique);
    lookup.mockResolvedValueOnce(null).mockResolvedValueOnce({ ownerId: "other" } as never);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await assertOwner("pet", "caller").catch((err: unknown) => v5JsonError(err, "test-trace"));
      expect(response).toBeInstanceOf(Response);
      if (!(response instanceof Response)) throw new Error("预期收到错误响应");
      expect(response.status).toBe(403);
      expect(response.headers.get("x-trace-id")).toBe("test-trace");
      await expect(response.json()).resolves.toEqual({
        ok: false, data: null, error: { code: "PET_FORBIDDEN", message: "无权访问该宠物档案" }, trace_id: "test-trace",
      });
    }
  });

  it("识别订单主人、接单人和关联服务方，并区分拒绝与缺失", async () => {
    const order = { ownerId: "owner", sitterId: "sitter", provider: { userId: "provider-user" } };
    vi.mocked(prisma.order.findUnique).mockResolvedValue(order as never);
    for (const actor of ["owner", "sitter", "provider-user"]) {
      await expect(assertOrderParticipant("order", actor)).resolves.toEqual(order);
    }
    await expect(assertOrderParticipant("order", "outsider")).rejects.toMatchObject({ code: "ORDER_FORBIDDEN", httpStatus: 403 });
    vi.mocked(prisma.order.findUnique).mockResolvedValue(null);
    await expect(assertOrderParticipant("order", "owner")).rejects.toMatchObject({ code: "ORDER_NOT_FOUND", httpStatus: 404 });
  });
});

describe("幂等", () => {
  it("只执行一次处理器，拒绝不同内容，并允许过期后复用", async () => {
    type RecordData = { requestHash: string; statusCode: number; responseBody: unknown; expiresAt: Date };
    let record: RecordData | null = null;
    const tx = {
      $executeRaw: vi.fn(),
      idempotencyRecord: {
        findUnique: vi.fn(async () => record),
        create: vi.fn(async ({ data }: { data: RecordData }) => { record = data; }),
        update: vi.fn(async ({ data }: { data: RecordData }) => { record = data; }),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation((async (operation: (db: typeof tx) => unknown) => operation(tx)) as never);
    const handler = vi.fn(async () => ({ statusCode: 201, responseBody: { id: 1 } }));
    const options = { userId: "user", key: "retry", route: "/pets", body: { name: "雪球" }, handler };
    const response = await runIdempotent(options);
    await expect(runIdempotent(options)).resolves.toEqual(response);
    await expect(runIdempotent({ ...options, body: {} })).rejects.toMatchObject({
      code: "IDEMPOTENCY_KEY_REUSED", httpStatus: 409,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    const saved = await tx.idempotencyRecord.findUnique();
    if (!saved) throw new Error("预期存在幂等记录");
    saved.expiresAt = new Date(0);
    await expect(runIdempotent({ ...options, body: {} })).resolves.toEqual(response);
    expect(handler).toHaveBeenCalledTimes(2);
    expect(tx.idempotencyRecord.update).toHaveBeenCalledTimes(1);
  });
});
