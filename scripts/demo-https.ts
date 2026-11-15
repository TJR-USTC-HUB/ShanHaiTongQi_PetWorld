import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { X509Certificate } from "node:crypto";
import { lanAddress } from "./lan-ip";

/**
 * 给手机演示用的本地 HTTPS：在本机起一个 HTTPS 反向代理（默认 3443），转发到正在运行的 `pnpm dev`（3000）。
 * 手机用 https://局域网IP:3443/ 打开后是安全上下文，浏览器才允许定位和相机。
 *
 * 证书是本机自己生成的，不是公共证书：
 * - 在 .certs/ 生成一个本地 CA（私钥只留在这台电脑，已加入 .gitignore）和一张只含局域网 IP 的服务器证书；
 * - CA 带“名称约束”，只能签发私有网段（192.168/10/172.16–31）的 IP 证书，即使 CA 被拿走也签不了真实网站；
 * - CA 证书（不含私钥）复制到 public/demo-ca.crt，手机从 http://局域网IP:3000/demo-ca.crt 下载并安装一次。
 * 用法：pnpm demo:https [HTTPS端口] [上游端口]
 */
const httpsPort = Number(process.argv[2] ?? process.env.DEMO_HTTPS_PORT ?? 3443);
const upstreamPort = Number(process.argv[3] ?? process.env.PORT ?? 3000);
const lan = lanAddress();
if (!lan) { console.error("没有找到局域网地址：请确认电脑已连接 Wi-Fi。"); process.exit(1); }

const dir = path.resolve(".certs");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = (name: string) => path.join(dir, name);
const openssl = (...args: string[]) => execFileSync("openssl", args, { stdio: ["ignore", "pipe", "pipe"] });
/** 生成不加密的私钥：OpenSSL 3+ 用 -noenc，LibreSSL/旧版用 -nodes。 */
function opensslReq(...args: string[]) {
  try { openssl("req", ...args, "-noenc"); } catch { openssl("req", ...args, "-nodes"); }
}

// 1. 本地 CA（只生成一次）
if (!existsSync(file("ca.crt")) || !existsSync(file("ca.key"))) {
  writeFileSync(file("ca.cnf"), `[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no
[dn]
CN = 山海同栖本地演示 CA（仅限局域网IP）
[v3_ca]
basicConstraints = critical, CA:TRUE, pathlen:0
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
nameConstraints = critical, permitted;IP:192.168.0.0/255.255.0.0, permitted;IP:10.0.0.0/255.0.0.0, permitted;IP:172.16.0.0/255.240.0.0, permitted;IP:127.0.0.1/255.255.255.255
`);
  opensslReq("-x509", "-new", "-newkey", "rsa:2048", "-sha256", "-days", "825", "-keyout", file("ca.key"), "-out", file("ca.crt"), "-config", file("ca.cnf"), "-extensions", "v3_ca");
  console.log("已生成本地 CA：.certs/ca.crt（私钥 .certs/ca.key 只留在本机）");
}

// 2. 服务器证书：每次运行按当前局域网 IP 重新签（IP 变了也能用）
writeFileSync(file("server.cnf"), `[req]
distinguished_name = dn
prompt = no
[dn]
CN = ${lan.address}
`);
writeFileSync(file("server.ext"), `basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = IP:${lan.address}, IP:127.0.0.1, DNS:localhost
`);
opensslReq("-new", "-newkey", "rsa:2048", "-sha256", "-keyout", file("server.key"), "-out", file("server.csr"), "-config", file("server.cnf"));
openssl("x509", "-req", "-sha256", "-days", "397", "-in", file("server.csr"), "-CA", file("ca.crt"), "-CAkey", file("ca.key"), "-CAcreateserial", "-out", file("server.crt"), "-extfile", file("server.ext"));
// 校验：服务器证书必须能被本地 CA 验证通过（含名称约束）
openssl("verify", "-CAfile", file("ca.crt"), file("server.crt"));

// 3. 把 CA 证书（公开部分）放到 public/，手机下载安装
copyFileSync(file("ca.crt"), path.resolve("public", "demo-ca.crt"));
const fingerprint = new X509Certificate(readFileSync(file("ca.crt"))).fingerprint256;

// 4. HTTPS 反向代理（含 WebSocket 升级，保证开发服务的热更新连接可用）
const server = https.createServer({ key: readFileSync(file("server.key")), cert: readFileSync(file("server.crt")) }, (request, response) => {
  const upstream = http.request({ host: "127.0.0.1", port: upstreamPort, method: request.method, path: request.url,
    headers: { ...request.headers, "x-forwarded-proto": "https", "x-forwarded-host": request.headers.host ?? "" } }, (reply) => {
    response.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(response);
  });
  upstream.on("error", () => { if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain; charset=utf-8" }); response.end("本机开发服务没有运行：请先在另一个终端执行 pnpm dev"); });
  request.pipe(upstream);
});
server.on("upgrade", (request, socket, head) => {
  const upstream = net.connect(upstreamPort, "127.0.0.1", () => {
    upstream.write(`${request.method} ${request.url} HTTP/${request.httpVersion}\r\n${Object.entries(request.headers).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : value}`).join("\r\n")}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});
server.listen(httpsPort, "0.0.0.0", () => {
  const sha = createHash("sha256").update(readFileSync(file("ca.crt"))).digest("hex").slice(0, 16);
  console.log(`\nHTTPS 代理已启动：https://${lan.address}:${httpsPort}/  →  http://127.0.0.1:${upstreamPort}/`);
  console.log(`\n手机上第一次需要安装一次证书：`);
  console.log(`  1. 手机浏览器打开 http://${lan.address}:${upstreamPort}/demo-ca.crt 下载（或把 .certs/ca.crt 传到手机）`);
  console.log(`  2. 设置 → 安全（或“密码与安全/系统安全”）→ 加密与凭据 → 安装证书 → CA 证书 → 选择下载的文件`);
  console.log(`  3. 核对证书指纹 SHA-256 开头：${fingerprint.replace(/:/g, "").slice(0, 16).toLowerCase()}（文件摘要 ${sha}）`);
  console.log(`  4. 用手机 Chrome 打开 https://${lan.address}:${httpsPort}/ ，浏览器会弹出定位授权`);
  console.log(`二维码：pnpm demo:qr --https\n保持这个窗口运行；Ctrl+C 停止。`);
});
