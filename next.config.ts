import { networkInterfaces } from "node:os";
import type { NextConfig } from "next";
import { legacyMobileViews } from "./src/lib/auth-navigation";

/** 本机所有私有 IPv4：手机用 http://局域网IP 访问开发服务时，Next 开发服务需要允许这些来源。 */
function localNetworkOrigins(): string[] {
  return Object.values(networkInterfaces()).flatMap((items) => items ?? [])
    .filter((item) => item.family === "IPv4" && !item.internal).map((item) => item.address);
}

const nextConfig: NextConfig = {
  typedRoutes: false,
  async redirects() {
    return Object.entries(legacyMobileViews).map(([source, view]) => ({
      source,
      destination: `/mobile?view=${view}`,
      permanent: false,
    }));
  },
  // NEXT_DIST_DIR：换版时先把新版构建到另一个目录、验证通过后再切换，正在运行的服务不受影响
  distDir: process.env.NEXT_DIST_DIR ?? (process.env.PETWORLD_E2E === "true" ? ".next-e2e" : ".next"),
  // cpolar / ngrok 等内网穿透域名也要允许，否则开发服务会拦住 /_next/* 脚本，页面不能交互（封面上滑进不了登录）。
  // 通配符一个 * 只匹配一级，cpolar 的地址是 xxxx.r10.cpolar.top（两级），所以写 1~3 级（只影响 next dev）
  allowedDevOrigins: [...localNetworkOrigins(), ...["cpolar.top", "cpolar.cn", "cpolar.io", "ngrok-free.app", "ngrok.app"].flatMap((domain) => [`*.${domain}`, `*.*.${domain}`, `*.*.*.${domain}`])],
};
export default nextConfig;
