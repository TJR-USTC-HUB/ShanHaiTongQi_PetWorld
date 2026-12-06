import "dotenv/config";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { isolatedTestDatabase } from "./test-database";

const resolve = createRequire(path.join(process.cwd(), "package.json")).resolve;
let testUrl: string;
try { testUrl = isolatedTestDatabase(process.env.DATABASE_URL_TEST, process.env.DATABASE_URL); }
catch (error) { console.error((error as Error).message); process.exit(1); }

// Keep browser regression fixtures, model calls and build output away from
// the local app a developer is using. Keys are ephemeral and never printed.
const env: NodeJS.ProcessEnv = {
  ...process.env, DATABASE_URL: testUrl, AI_MODE: "fake", DEMO_MODE: "true",
  // 浏览器回归不继承开发机上的真实知乎凭据，也不向外部发起授权。
  ZHIHU_OAUTH_APP_ID: "", ZHIHU_OAUTH_APP_KEY: "", ZHIHU_ACCESS_SECRET: "", ZHIHU_OAUTH_REDIRECT_URI: "",
  VITEST: "false", PETWORLD_E2E: "true", VISION_VERIFY: "off", // 图片内容核验会把照片发往第三方模型，回归测试不开启 WECHAT_GATEWAY_BASE_URL: "",
  PHONE_ENC_KEY: randomBytes(32).toString("base64"), PHONE_HMAC_KEY: randomBytes(32).toString("base64"),
  ADMIN_BOOTSTRAP_USERNAME: `admin_e2e_${randomBytes(6).toString("hex")}`,
  ADMIN_BOOTSTRAP_PASSWORD: randomBytes(32).toString("base64url"),
};
function run(entry: string, args: string[]) {
  const result = spawnSync(process.execPath, [resolve(entry), ...args], { env, stdio: "inherit" });
  if (result.error) console.error("测试子进程启动失败");
  return result.status ?? 1;
}
for (const args of [["migrate", "deploy"], ["db", "seed"]]) {
  const status = run("prisma/build/index.js", args);
  if (status !== 0) process.exit(status);
}
const adminStatus = run("tsx/cli", ["scripts/bootstrap-admin.ts"]);
if (adminStatus !== 0) process.exit(adminStatus);
// 补证恢复用例需要完整阶段资料；只在已核实隔离的测试库创建。
const stagesStatus = run("tsx/cli", ["scripts/demo-seed-stages.ts"]);
if (stagesStatus !== 0) process.exit(stagesStatus);
process.exit(run("@playwright/test/cli", ["test", ...process.argv.slice(2)]));
