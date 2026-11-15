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
  allowedDevOrigins: localNetworkOrigins(),
};
export default nextConfig;
