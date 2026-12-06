import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { config as loadEnv } from "dotenv";

loadEnv({ path: path.join(process.cwd(), ".env.local") });
loadEnv({ path: path.join(process.cwd(), ".env") });

const resolveModule = createRequire(path.join(process.cwd(), "package.json"));
const port = process.env.MOBILE_V2_PORT || "3191";
if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) throw new Error("MOBILE_V2_PORT 必须为 1024–65535 的端口");
if (process.argv.includes("--migrate")) {
  const migration = spawnSync(process.execPath, [resolveModule.resolve("prisma/build/index.js"), "migrate", "deploy"], { stdio: "inherit", windowsHide: true, env: process.env });
  process.exit(migration.status ?? 1);
}
const nextEntry = resolveModule.resolve("next/dist/bin/next");
if (process.argv.includes("--check")) {
  console.log(JSON.stringify({ entry: `http://127.0.0.1:${port}/mobile-v2`, distDir: ".next-mobile-v2", nextAvailable: Boolean(nextEntry) }));
  process.exit(0);
}
const child = spawn(process.execPath, [nextEntry, "dev", "--hostname", "0.0.0.0", "--port", port], {
  stdio: "inherit", windowsHide: true,
  env: { ...process.env, NODE_ENV: "development", NEXT_DIST_DIR: ".next-mobile-v2" },
});
child.on("error", () => { console.error("手机端 V2 未能启动，请检查本地依赖与端口"); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
