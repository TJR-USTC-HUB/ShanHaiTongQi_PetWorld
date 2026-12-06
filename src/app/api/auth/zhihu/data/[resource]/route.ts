import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireCurrentUser, V5ApiError, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { SESSION_COOKIE } from "@/server/auth/session";
import { findZhihuGrant, ZHIHU_CONNECTION_COOKIE } from "@/server/auth/zhihu-session";
import { readZhihuUserData, type ZhihuUserResource } from "@/server/auth/zhihu-api";

export async function GET(request: NextRequest, context: { params: Promise<{ resource: string }> }) {
  const trace = randomUUID();
  try {
    const user = await requireCurrentUser();
    const grant = findZhihuGrant(request.cookies.get(ZHIHU_CONNECTION_COOKIE)?.value ?? "", user.id, request.cookies.get(SESSION_COOKIE)?.value ?? "");
    if (!grant) throw new V5ApiError("ZHIHU_OAUTH_REQUIRED", "连接已过期或尚未授权，请重新连接知乎", 401);
    const { resource } = await context.params;
    const data = await readZhihuUserData(grant.accessToken, resource as ZhihuUserResource, { limit: 1, favlistUrlToken: request.nextUrl.searchParams.get("favlistUrlToken") ?? undefined });
    return v5JsonOk(data, trace);
  } catch (error) { return v5JsonError(error, trace); }
}
