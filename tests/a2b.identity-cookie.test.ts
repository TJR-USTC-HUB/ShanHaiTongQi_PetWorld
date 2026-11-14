import { afterEach, describe, expect, it } from "vitest";
import { authCookieOptions } from "@/server/integration/identity-sync";

const originalNodeEnv = process.env.NODE_ENV;
const mutableEnv = process.env as Record<string, string | undefined>;

afterEach(() => {
  if (originalNodeEnv === undefined) delete mutableEnv.NODE_ENV;
  else mutableEnv.NODE_ENV = originalNodeEnv;
});

describe("微信授权绑定 Cookie", () => {
  it("本地 HTTP 测试和开发环境不设置 Secure，浏览器可以回传绑定", () => {
    mutableEnv.NODE_ENV = "test";
    expect(authCookieOptions(new Date()).secure).toBe(false);
  });

  it("生产环境保持 Secure，避免授权绑定通过明文 HTTP 传输", () => {
    mutableEnv.NODE_ENV = "production";
    expect(authCookieOptions(new Date()).secure).toBe(true);
  });
});
