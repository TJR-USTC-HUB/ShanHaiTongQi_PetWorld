import { defineConfig, devices } from "@playwright/test";

if (process.env.PETWORLD_E2E !== "true") throw new Error("请使用 pnpm e2e，通过独立测试库运行浏览器检查");

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  fullyParallel: false,
  // Demo identities share one database; serial workers keep cross-flow seed
  // state deterministic while each F4 test still uses two browser contexts.
  workers: 1,
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:3100", actionTimeout: 15_000, trace: "retain-on-failure", viewport: { width: 390, height: 844 }, launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } },
  webServer: { command: "pnpm dev --hostname 127.0.0.1 --port 3100", url: "http://127.0.0.1:3100", reuseExistingServer: false, timeout: 120_000 },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 } } }],
});
