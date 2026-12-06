import { describe, expect, it } from "vitest";
import { loginHref, safeLoginReturn } from "@/lib/auth-navigation";

describe("登录后的站内返回路径", () => {
  it("登录默认进入手机端，旧页面保留会话并定位到对应功能", () => {
    expect(safeLoginReturn(undefined)).toBe("/mobile");
    expect(safeLoginReturn("/calendar")).toBe("/mobile?view=archive");
    expect(safeLoginReturn("/me")).toBe("/mobile?view=profile");
    expect(safeLoginReturn("/pets?petId=pet-123")).toBe("/mobile?petId=pet-123&view=archive");
    expect(safeLoginReturn("/assistant?conversationId=conversation-123#plan")).toBe("/mobile?conversationId=conversation-123&view=publish#plan");
    expect(new URL(loginHref("/assistant?conversationId=conversation-123"), "http://app.local").searchParams.get("next")).toBe("/mobile?conversationId=conversation-123&view=publish");
    expect(safeLoginReturn("/admin/orders?status=CONFIRMED")).toBe("/admin/orders?status=CONFIRMED");
  });

  it.each([
    "https://outside.example", "//outside.example", "/\\outside.example", "/%2foutside.example", "/%252foutside.example", "/%255coutside.example",
    "/%0d%0aLocation:https://outside.example", "/%", "/login?next=/pets", "/%6cogin", "/api/auth/logout", "/%2561pi/auth/logout", "/a/../login",
  ])("拒绝外站、混淆编码和登录/API循环目标 %s", (target) => {
    expect(safeLoginReturn(target)).toBe("/mobile");
  });
});
