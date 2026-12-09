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
  // 本机没有全局 pnpm 时用 npx 起同一个服务，命令其余部分与 pnpm 一致。
  // PW_PROD=1 时改用生产构建启动：部分受限环境不允许 next dev 成批清理热更新文件，
  // 且发布前本来就要在生产形态下跑一遍同样的用例。
  webServer: {
    command: process.env.PW_PROD === "1"
      ? "npx next build && npx next start --hostname 127.0.0.1 --port 3100"
      : "npx next dev --hostname 127.0.0.1 --port 3100",
    url: "http://127.0.0.1:3100",
    reuseExistingServer: false,
    timeout: 600_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 } } }],
});
