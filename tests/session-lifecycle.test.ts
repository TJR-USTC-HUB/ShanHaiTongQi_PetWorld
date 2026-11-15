import { describe, expect, it } from "vitest";
import { classifySession, SESSION_RULES, type SessionFacts } from "@/server/conversation/session-lifecycle";

const now = new Date("2026-11-15T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const base = (overrides: Partial<SessionFacts>): SessionFacts => ({ now, phase: "INTAKE", createdAt: ago(60_000), updatedAt: ago(60_000), orderStatus: null, messageCount: 2, hasDrafts: false, ...overrides });

describe("会话归档协议", () => {
  it("已归档的不再处理", () => expect(classifySession(base({ phase: "ARCHIVED", orderStatus: "COMPLETED" }))).toEqual({ archive: false }));
  it("订单完成/已归档/已取消：立即归档", () => {
    expect(classifySession(base({ orderStatus: "COMPLETED" }))).toEqual({ archive: true, reason: "ORDER_COMPLETED" });
    expect(classifySession(base({ orderStatus: "ARCHIVED" }))).toEqual({ archive: true, reason: "ORDER_COMPLETED" });
    expect(classifySession(base({ orderStatus: "CANCELLED" }))).toEqual({ archive: true, reason: "ORDER_CANCELLED" });
  });
  it("进行中的订单不归档（方案待确认、履约中、待验收都保留）", () => {
    for (const status of ["PLAN_REVIEW", "PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"]) {
      expect(classifySession(base({ orderStatus: status, updatedAt: ago(7 * 24 * 3_600_000) }))).toEqual({ archive: false });
    }
  });
  it("订单停在草稿/待补充：超过 24 小时才算被遗弃", () => {
    expect(classifySession(base({ orderStatus: "NEEDS_INFO", updatedAt: ago(SESSION_RULES.staleOrderDraftMs - 1000) }))).toEqual({ archive: false });
    expect(classifySession(base({ orderStatus: "NEEDS_INFO", updatedAt: ago(SESSION_RULES.staleOrderDraftMs + 1000) }))).toEqual({ archive: true, reason: "ORDER_ABANDONED" });
  });
  it("空会话（没消息没草稿没订单）超过 30 分钟：失败/没开始，归档；刚开的不动", () => {
    expect(classifySession(base({ messageCount: 0, createdAt: ago(5 * 60_000), updatedAt: ago(5 * 60_000) }))).toEqual({ archive: false });
    expect(classifySession(base({ messageCount: 0, createdAt: ago(SESSION_RULES.emptyAbandonedMs + 1000), updatedAt: ago(SESSION_RULES.emptyAbandonedMs + 1000) }))).toEqual({ archive: true, reason: "EMPTY_ABANDONED" });
  });
  it("有消息或草稿的空订单会话：超过 6 小时没动才归档", () => {
    expect(classifySession(base({ updatedAt: ago(SESSION_RULES.staleNoOrderMs - 1000), hasDrafts: true }))).toEqual({ archive: false });
    expect(classifySession(base({ updatedAt: ago(SESSION_RULES.staleNoOrderMs + 1000), hasDrafts: true }))).toEqual({ archive: true, reason: "STALE_NO_ORDER" });
  });
  it("有草稿的新会话即使没有消息也不算空会话", () => {
    expect(classifySession(base({ messageCount: 0, hasDrafts: true, createdAt: ago(SESSION_RULES.emptyAbandonedMs + 1000), updatedAt: ago(60_000) }))).toEqual({ archive: false });
  });
});
