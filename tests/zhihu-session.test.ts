import { afterEach, describe, expect, it, vi } from "vitest";
import { consumeZhihuRequest, findZhihuGrant, hasZhihuRequest, rememberZhihuRequest, removeZhihuGrant, saveZhihuGrant } from "@/server/auth/zhihu-session";

vi.mock("@/server/auth/session", () => ({ requireCurrentUser: vi.fn() }));
vi.mock("@/server/db", () => ({ prisma: {} }));
afterEach(() => { vi.useRealTimers(); });
describe("知乎连接的会话隔离", () => {
  it("授权请求仅允许发起账号和原登录会话消费一次", () => {
    const state = "connection-state";
    rememberZhihuRequest(state, "owner-a", "session-a");
    expect(hasZhihuRequest(state)).toBe(true);
    expect(() => consumeZhihuRequest(state, "owner-b", "session-a")).toThrow(expect.objectContaining({ code: "INVALID_OAUTH_SESSION" }));
    expect(() => consumeZhihuRequest(state, "owner-a", "session-b")).toThrow(expect.objectContaining({ code: "INVALID_OAUTH_SESSION" }));
    consumeZhihuRequest(state, "owner-a", "session-a");
    expect(hasZhihuRequest(state)).toBe(false);
    expect(() => consumeZhihuRequest(state, "owner-a", "session-a")).toThrow();
  });
  it("连接不向另一个账号或同账号的另一登录会话提供令牌", () => {
    const grant = saveZhihuGrant("owner-a", "session-a", { accessToken: "test-token", expiresIn: 3600 });
    expect(grant).not.toHaveProperty("accessToken");
    expect(findZhihuGrant(grant.key, "owner-b", "session-a")).toBeUndefined();
    expect(findZhihuGrant(grant.key, "owner-a", "session-b")).toBeUndefined();
    removeZhihuGrant(grant.key, "owner-b", "session-a");
    expect(findZhihuGrant(grant.key, "owner-a", "session-a")?.accessToken).toBe("test-token");
    removeZhihuGrant(grant.key, "owner-a", "session-a");
    expect(findZhihuGrant(grant.key, "owner-a", "session-a")).toBeUndefined();
  });
  it("过期的请求和授权无法继续使用", () => {
    vi.useFakeTimers();
    rememberZhihuRequest("expires", "owner-a", "session-a");
    const grant = saveZhihuGrant("owner-a", "session-a", { accessToken: "test-token", expiresIn: 1 });
    vi.advanceTimersByTime(601_000);
    expect(hasZhihuRequest("expires")).toBe(false);
    expect(findZhihuGrant(grant.key, "owner-a", "session-a")).toBeUndefined();
  });
  it("拒绝空登录会话，重新授权立即替换旧连接", () => {
    expect(() => rememberZhihuRequest("empty", "owner-a", "")).toThrow();
    expect(() => saveZhihuGrant("owner-a", "", { accessToken: "test-token", expiresIn: 60 })).toThrow();
    const old = saveZhihuGrant("owner-c", "session-c", { accessToken: "old-token", expiresIn: 60 });
    const next = saveZhihuGrant("owner-c", "session-c", { accessToken: "new-token", expiresIn: 60 });
    expect(findZhihuGrant(old.key, "owner-c", "session-c")).toBeUndefined();
    expect(findZhihuGrant(next.key, "owner-c", "session-c")?.accessToken).toBe("new-token");
    removeZhihuGrant(next.key, "owner-c", "session-c");
  });
});
