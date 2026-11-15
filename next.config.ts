import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

/** 本机所有私有 IPv4：手机用 http://局域网IP 访问开发服务时，Next 开发服务需要允许这些来源。 */
function localNetworkOrigins(): string[] {
  return Object.values(networkInterfaces()).flatMap((items) => items ?? [])
    .filter((item) => item.family === "IPv4" && !item.internal).map((item) => item.address);
}

const nextConfig: NextConfig = {
  typedRoutes: false,
  distDir: process.env.PETWORLD_E2E === "true" ? ".next-e2e" : ".next",
  // cpolar / ngrok 等内网穿透域名也要允许，否则开发服务会拦住它们的资源请求（只影响 next dev）
  allowedDevOrigins: [...localNetworkOrigins(), "*.cpolar.top", "*.cpolar.cn", "*.cpolar.io", "*.r1.vip.cpolar.cn", "*.ngrok-free.app", "*.ngrok.app"],
};
export default nextConfig;
