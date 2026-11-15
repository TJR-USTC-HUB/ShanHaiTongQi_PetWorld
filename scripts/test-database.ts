/** Do not let test migrations or fixture cleanup touch the development DB. */
export function isolatedTestDatabase(testUrl: string | undefined, developmentUrl: string | undefined): string {
  if (!testUrl) throw new Error("DATABASE_URL_TEST 未配置");
  function identity(value: string) {
    const url = new URL(value);
    if (!["postgres:", "postgresql:"].includes(url.protocol)) throw new Error("INVALID_TEST_DATABASE");
    const host = ["127.0.0.1", "::1", "[::1]", "localhost"].includes(url.hostname.toLowerCase()) ? "localhost" : url.hostname.toLowerCase();
    return `${host}:${url.port || "5432"}${decodeURIComponent(url.pathname)}`;
  }
  try {
    if (developmentUrl && identity(testUrl) === identity(developmentUrl)) throw new Error("TEST_DATABASE_NOT_ISOLATED");
    identity(testUrl);
  } catch { throw new Error("测试库配置无效或与开发库相同，未执行迁移或测试"); }
  return testUrl;
}
