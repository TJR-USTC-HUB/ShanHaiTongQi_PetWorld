import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";

/**
 * 用 cpolar 把本机开发服务映射成带正规证书的 https 公网地址（手机定位、相机直接可用，不用装证书）。
 * 用法：pnpm demo:tunnel            （默认映射 3000，不加访问密码）
 *       pnpm demo:tunnel --auth     （给公网地址加访问密码，用户名 demo）
 *
 * - 需要先自己执行一次：~/Downloads/cpolar/cpolar authtoken <你的令牌>（令牌是密钥，本脚本不读取、不打印）。
 * - 默认不加访问密码（手机直接打开）；--auth 时随机密码保存在 ~/.cpolar-demo-auth（权限 600，每次沿用）。
 * - 打印公网地址，并生成二维码 experiments/phone-entry-qr-cpolar.png。Ctrl+C 关闭隧道。
 * - 注意：不加密码时任何拿到地址的人都能打开并用公开的演示验证码登录，只在演示时开。
 */
const bin = process.env.CPOLAR_BIN ?? path.join(os.homedir(), "Downloads", "cpolar", "cpolar");
const port = process.argv.find((arg) => /^\d+$/.test(arg)) ?? "3000";
if (!existsSync(bin)) { console.error(`没有找到 cpolar：${bin}\n请先下载官方 macOS 版并解压，或用 CPOLAR_BIN 指定路径。`); process.exit(1); }

// 只检查“是否已配置令牌”，不读取令牌内容
const configFile = path.join(os.homedir(), ".cpolar", "cpolar.yml");
const hasToken = existsSync(configFile) && /^\s*authtoken\s*:\s*\S+/m.test(readFileSync(configFile, "utf8"));
if (!hasToken) {
  console.error(`还没有配置 cpolar 令牌。请先在终端自己执行（令牌在 cpolar 官网后台复制）：\n  ${bin} authtoken <你的令牌>\n然后再运行 pnpm demo:tunnel。`);
  process.exit(1);
}

const useAuth = process.argv.includes("--auth");
const authFile = path.join(os.homedir(), ".cpolar-demo-auth");
let credentials = "";
if (useAuth) {
  if (!existsSync(authFile)) { writeFileSync(authFile, `demo:${randomBytes(9).toString("base64url")}\n`); chmodSync(authFile, 0o600); }
  credentials = readFileSync(authFile, "utf8").trim();
}
const [user, password] = [credentials.split(":")[0], credentials.split(":").slice(1).join(":")];

console.log(`正在映射 http://127.0.0.1:${port} …（Ctrl+C 关闭）`);
const child = spawn(bin, ["http", ...(useAuth ? [`-httpauth=${credentials}`] : []), "-log=stdout", "-log-level=info", port], { stdio: ["ignore", "pipe", "pipe"] });
let announced = false;
const onData = (chunk: Buffer) => {
  const text = chunk.toString();
  const url = text.match(/https:\/\/[a-z0-9.-]+\.(?:cpolar\.top|cpolar\.cn|cpolar\.io|vip\.cpolar\.cn)\S*/i)?.[0]?.replace(/[",\s].*$/, "");
  if (url && !announced) {
    announced = true;
    const target = `${url.replace(/\/+$/, "")}/demo/start`; // 扫码先退出旧账号，从封面上滑进入登录
    console.log(`\n公网 https 地址：${target}\n${useAuth ? `访问用户名：${user}\n访问密码：${password}\n（打开时浏览器会先要求输入）` : "（没有访问密码，拿到地址的人都能打开）"}\n演示完请 Ctrl+C 关闭隧道\n`);
    spawnSync("pnpm", ["exec", "tsx", "scripts/demo-qr.ts", `--url=${target}`], { stdio: "inherit" });
  } else if (/error|failed|invalid|expired/i.test(text) && !announced) process.stderr.write(text);
};
child.stdout.on("data", onData); child.stderr.on("data", onData);
child.on("exit", (code) => { console.log(`隧道已关闭（退出码 ${code}）`); process.exit(code ?? 0); });
process.on("SIGINT", () => child.kill("SIGINT"));
