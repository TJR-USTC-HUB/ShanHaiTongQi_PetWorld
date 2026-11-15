import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { isolatedTestDatabase } from "./test-database";

const resolve = createRequire(path.join(process.cwd(), "package.json")).resolve;
let testUrl: string;
try { testUrl = isolatedTestDatabase(process.env.DATABASE_URL_TEST, process.env.DATABASE_URL); }
catch (error) { console.error((error as Error).message); process.exit(1); }
function run(entry: string, args: string[], env: NodeJS.ProcessEnv) {
  const result = spawnSync(process.execPath, [resolve(entry), ...args], { env, stdio: "inherit" });
  if (result.error) console.error(result.error);
  if (result.signal) console.error(`Test subprocess terminated by signal ${result.signal}`);
  return result.status ?? 1;
}

// Keep integration tests independent from a developer's .env. These are
// deterministic test-only keys supplied to the child process and never
// written to disk or used by dev/production commands.
const env = {
  ...process.env,
  DATABASE_URL: testUrl,
  PHONE_ENC_KEY: "ERERERERERERERERERERERERERERERERERERERERERE=",
  PHONE_HMAC_KEY: "IiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiI=",
};
if (!env.DATABASE_URL) { console.error("DATABASE_URL_TEST 未配置"); process.exit(1); }
const migration = run("prisma/build/index.js", ["migrate", "deploy"], env);
if (migration !== 0) process.exit(migration);
// Keep the configured model mode for business tests. With AI_MODE=real and a
// configured provider key, tests exercise the real model; without a key the
// adapter still reports its explicit rule fallback rather than pretending a
// model ran. Individual unit tests may inject a local adapter when testing
// validation and failure handling.
// 可传文件名或 vitest 参数，只跑需要的：pnpm test tests/x.test.ts；pnpm test --changed origin/main（只跑受改动影响的）
process.exit(run("vitest/vitest.mjs", ["run", "--testTimeout=30000", ...process.argv.slice(2)], { ...env, AI_MODE: process.env.AI_MODE?.trim() || "real", VITEST: "true", VISION_VERIFY: "off" }));
