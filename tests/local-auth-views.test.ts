import { describe, expect, it } from "vitest";
import { loginHref, safeLoginReturn } from "@/lib/auth-navigation";

describe("登录后的站内返回路径", () => {
  it("保留合法页面和对应会话，未提供目标时仍去建档页", () => {
    expect(safeLoginReturn(undefined)).toBe("/onboarding");
    expect(safeLoginReturn("/calendar")).toBe("/calendar");
    expect(safeLoginReturn("/assistant?conversationId=conversation-123#plan")).toBe("/assistant?conversationId=conversation-123#plan");
    expect(new URL(loginHref("/assistant?conversationId=conversation-123"), "http://app.local").searchParams.get("next")).toBe("/assistant?conversationId=conversation-123");
  });

  it.each([
    "https://outside.example", "//outside.example", "/\\outside.example", "/%2foutside.example", "/%252foutside.example", "/%255coutside.example",
    "/%0d%0aLocation:https://outside.example", "/%", "/login?next=/pets", "/%6cogin", "/api/auth/logout", "/%2561pi/auth/logout", "/a/../login",
  ])("拒绝外站、混淆编码和登录/API循环目标 %s", (target) => {
    expect(safeLoginReturn(target)).toBe("/onboarding");
  });
});
