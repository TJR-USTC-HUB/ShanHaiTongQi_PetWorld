import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireCurrentUser, V5ApiError, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { SESSION_COOKIE } from "@/server/auth/session";
import { findZhihuGrant, removeZhihuGrant, ZHIHU_CONNECTION_COOKIE } from "@/server/auth/zhihu-session";
import { isZhihuOAuthConfigured, ZHIHU_STATE_COOKIE_PATH } from "@/server/auth/zhihu-oauth";

export async function GET(request: NextRequest) {
  const trace = randomUUID();
  try {
    const user = await requireCurrentUser();
    const grant = findZhihuGrant(request.cookies.get(ZHIHU_CONNECTION_COOKIE)?.value ?? "", user.id, request.cookies.get(SESSION_COOKIE)?.value ?? "");
    return v5JsonOk({ enabled: isZhihuOAuthConfigured(), apiConfigured: Boolean(process.env.ZHIHU_ACCESS_SECRET?.trim()), connected: Boolean(grant), expiresAt: grant ? new Date(grant.expiresAt).toISOString() : null }, trace);
  } catch (error) { return v5JsonError(error, trace); }
}
export async function DELETE(request: NextRequest) {
  const trace = randomUUID();
  try {
    if (request.headers.get("origin") !== request.nextUrl.origin) throw new V5ApiError("INVALID_ORIGIN", "请从当前页面断开连接", 403);
    const user = await requireCurrentUser();
    removeZhihuGrant(request.cookies.get(ZHIHU_CONNECTION_COOKIE)?.value ?? "", user.id, request.cookies.get(SESSION_COOKIE)?.value ?? "");
    const response = v5JsonOk({ connected: false }, trace);
    response.cookies.set(ZHIHU_CONNECTION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", maxAge: 0, path: ZHIHU_STATE_COOKIE_PATH });
    return response;
  } catch (error) { return v5JsonError(error, trace); }
}
