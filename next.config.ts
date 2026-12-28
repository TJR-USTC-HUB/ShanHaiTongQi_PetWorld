import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";

/** 本机所有私有 IPv4：手机用 http://局域网IP 访问开发服务时，Next 开发服务需要允许这些来源。 */
function localNetworkOrigins(): string[] {
  return Object.values(networkInterfaces()).flatMap((items) => items ?? [])
    .filter((item) => item.family === "IPv4" && !item.internal).map((item) => item.address);
}

const nextConfig: NextConfig = {
  typedRoutes: false,
  ...(process.env.PETWORLD_VISUAL_PREVIEW === "true" ? { devIndicators: false as const } : {}),
  async redirects() {
    return [
      { source: "/assistant", destination: "/mobile/publish", permanent: false },
      { source: "/pets", destination: "/mobile/archive", permanent: false },
      { source: "/pets/:id", destination: "/mobile/archive?petId=:id", permanent: false },
      { source: "/pet/:id/profile", destination: "/mobile/archive", permanent: false },
      { source: "/me", destination: "/mobile/me", permanent: false },
      { source: "/calendar", destination: "/mobile/service", permanent: false },
      { source: "/care", destination: "/mobile/home", permanent: false },
      { source: "/service", destination: "/mobile/service", permanent: false },
      { source: "/service/provider/:id*", destination: "/mobile/home", permanent: false },
      { source: "/orders", destination: "/mobile/service", permanent: false },
      { source: "/orders/:id", destination: "/mobile/service?orderId=:id", permanent: false },
      { source: "/notifications", destination: "/mobile/me", permanent: false },
      { source: "/sitter", destination: "/mobile/sitter", permanent: false },
      { source: "/sitter/tasks", destination: "/mobile/sitter", permanent: false },
      { source: "/sitter/orders", destination: "/mobile/sitter", permanent: false },
      { source: "/sitter/orders/:id", destination: "/mobile/sitter?orderId=:id", permanent: false },
      { source: "/provider/bookings/:id", destination: "/mobile/sitter?orderId=:id", permanent: false },
      { source: "/service/become-provider", destination: "/sitter/me", permanent: false },
    ];
  },
  // NEXT_DIST_DIR：换版时先把新版构建到另一个目录、验证通过后再切换，正在运行的服务不受影响
  distDir: process.env.NEXT_DIST_DIR ?? (process.env.PETWORLD_E2E === "true" ? ".next-e2e" : ".next"),
  allowedDevOrigins: [...localNetworkOrigins(), ...["cpolar.top", "cpolar.cn", "cpolar.io", "ngrok-free.app", "ngrok.app"].flatMap((domain) => [`*.${domain}`, `*.*.${domain}`, `*.*.*.${domain}`])],
};
export default nextConfig;
