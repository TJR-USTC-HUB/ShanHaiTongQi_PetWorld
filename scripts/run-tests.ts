import "dotenv/config";
import { spawnSync } from "node:child_process";
import path from "node:path";

const bin = (name: string) => path.join(process.cwd(), "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST };
if (!env.DATABASE_URL) { console.error("DATABASE_URL_TEST 未配置"); process.exit(1); }
const migration = spawnSync(bin("prisma"), ["migrate", "deploy"], { env, stdio: "inherit" });
if (migration.status !== 0) process.exit(migration.status ?? 1);
const tests = spawnSync(bin("vitest"), ["run"], { env: { ...process.env, VITEST: "true" }, stdio: "inherit" });
process.exit(tests.status ?? 1);
