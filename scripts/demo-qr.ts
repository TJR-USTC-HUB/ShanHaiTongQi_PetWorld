import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { lanAddress } from "./lan-ip";

/**
 * 生成“手机扫码打开演示”的二维码：手机只当前端，本机开发服务当后端。
 * 用法：pnpm demo:qr [端口]（默认 3000）。手机和电脑必须在同一个 Wi-Fi。
 * 二维码由 macOS 自带的 CoreImage（经 osascript）生成并用系统识别器读回校验，不引入依赖；其他系统只打印地址。
 */
// pnpm demo:qr            → http://局域网IP:3000/（手机没有定位和相机）
// pnpm demo:qr --https     → https://局域网IP:3443/（先 pnpm demo:https；手机定位和相机可用）
const https = process.argv.includes("--https");
const port = process.argv.find((arg) => /^\d+$/.test(arg)) ?? (https ? "3443" : process.env.PORT ?? "3000");
// pnpm demo:qr --url=https://xxxx.cpolar.top/  → 给任意地址（如 cpolar 映射的公网 https）生成二维码
const given = process.argv.find((arg) => arg.startsWith("--url="))?.slice(6);
const lan = lanAddress();
if (!lan && !given) { console.error("没有找到局域网地址：请确认电脑已连接 Wi-Fi。"); process.exit(1); }

const url = given ?? `${https ? "https" : "http"}://${lan!.address}:${port}/demo/start`; // 扫码先退出旧账号，从封面上滑进入登录
console.log(`手机打开：${url}${given ? "" : `   （网卡 ${lan!.name}）`}`);
const out = path.resolve("experiments", given ? "phone-entry-qr-cpolar.png" : "phone-entry-qr.png");
mkdirSync(path.dirname(out), { recursive: true });
const result = spawnSync("osascript", ["-l", "JavaScript", path.resolve("scripts", "qr.jxa.js"), url, out], { encoding: "utf8" });
const decoded = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
if (result.status === 0 && decoded === `OK ${url}`) console.log(`二维码已生成，并用系统识别器读回校验通过：${out}`);
else { console.error(`二维码没有生成（${decoded || "需要 macOS 的 osascript"}）；请直接在手机浏览器输入上面的地址。`); process.exitCode = 1; }
