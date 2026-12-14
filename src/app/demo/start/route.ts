import { destroySession } from "@/server/auth/session";
import { isDemoPassEnabled } from "@/server/demo-runtime";

/**
 * 演示入口：二维码指向这里。演示放行开启时先退出当前账号，再回到封面（上滑 → 账号登录），
 * 这样手机上次登录的账号不会跳过封面。关闭时只回封面，不动会话。
 */
export async function GET() {
  if (await isDemoPassEnabled()) await destroySession();
  return new Response(null, { status: 303, headers: { location: "/", "cache-control": "no-store" } });
}
