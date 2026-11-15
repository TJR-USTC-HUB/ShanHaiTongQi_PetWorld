import { describe, expect, it } from "vitest";
import { isolatedTestDatabase } from "../scripts/test-database";

describe("测试库保护", () => {
  it.each([
    ["postgresql://user@localhost:5432/petworld", "postgresql://user@127.0.0.1/petworld"],
    ["postgresql://user@localhost/%70etworld", "postgresql://user@localhost/petworld"],
    ["postgresql://other@[::1]/petworld?schema=integration", "postgresql://user@localhost/petworld"],
  ])("rejects the same local database despite aliases or credentials", (testUrl, developmentUrl) => {
    expect(() => isolatedTestDatabase(testUrl, developmentUrl)).toThrow("未执行迁移或测试");
  });
  it("requires an explicit valid PostgreSQL test database", () => {
    expect(() => isolatedTestDatabase(undefined, undefined)).toThrow("DATABASE_URL_TEST");
    expect(() => isolatedTestDatabase("not-a-url", undefined)).toThrow("未执行迁移或测试");
    expect(() => isolatedTestDatabase("https://localhost/petworld_test", undefined)).toThrow("未执行迁移或测试");
  });
  it("allows the configured separate test database", () => {
    const testUrl = "postgresql://user@localhost/petworld_test";
    expect(isolatedTestDatabase(testUrl, "postgresql://user@localhost/petworld")).toBe(testUrl);
  });
});
