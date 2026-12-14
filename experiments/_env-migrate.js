const fs = require("fs");
const { spawnSync } = require("child_process");
const text = fs.readFileSync(".env.local", "utf8");
for (const line of text.split(/\r?\n/)) {
  if (!line || line.startsWith("#")) continue;
  const i = line.indexOf("=");
  if (i <= 0) continue;
  const key = line.slice(0, i).trim();
  let val = line.slice(i + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
    val = val.slice(1, -1);
  }
  if (!(key in process.env) || !process.env[key]) process.env[key] = val;
}
const u = new URL(process.env.DATABASE_URL);
console.log("db host=" + u.hostname + " port=" + (u.port || "5432") + " name=" + u.pathname);
const r = spawnSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
  env: process.env,
  stdio: "inherit",
  shell: true,
});
process.exit(r.status || 0);
