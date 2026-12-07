import { randomUUID, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { V5ApiError, v5JsonError } from "@/lib/auth/guard";
import { createSession, requireCurrentUser, SESSION_COOKIE } from "@/server/auth/session";
import {
  consumeZhihuLoginRequest,
  consumeZhihuRequest,
  hasZhihuLoginRequest,
  saveZhihuGrant,
  ZHIHU_CONNECTION_COOKIE,
} from "@/server/auth/zhihu-session";
import {
  exchangeZhihuCodeForToken,
  getZhihuOAuthConfig,
  resolveOrCreateZhihuLoginUser,
  ZHIHU_STATE_COOKIE,
  ZHIHU_STATE_COOKIE_PATH,
} from "@/server/auth/zhihu-oauth";

export async function GET(request: NextRequest) {
  const traceId = randomUUID();
  const params = request.nextUrl.searchParams;
  const state = params.get("state") ?? "";
  const storedState = request.cookies.get(ZHIHU_STATE_COOKIE)?.value ?? "";
  const stateFormat = /^[a-f0-9]{64}$/;
  if (!stateFormat.test(state) || !stateFormat.test(storedState)
    || !timingSafeEqual(Buffer.from(state), Buffer.from(storedState))) {
    return v5JsonError(new V5ApiError("INVALID_OAUTH_STATE", "知乎登录状态无效，请重新发起登录", 400), traceId);
  }

  let response: NextResponse;
  try {
    const code = params.get("authorization_code") || params.get("code");
    if (!code) throw new V5ApiError("INVALID_OAUTH_CODE", "缺少知乎授权码，请重新发起登录", 400);
    if (hasZhihuLoginRequest(state)) {
      const pendingLogin = consumeZhihuLoginRequest(state);
      const token = await exchangeZhihuCodeForToken(code);
      const user = await resolveOrCreateZhihuLoginUser(token.accessToken);
      const created = await createSession(user.id);
      const grant = saveZhihuGrant(user.id, created.token, token);
      response = new NextResponse(null, { status: 302, headers: {
        location: pendingLogin.nextPath, "cache-control": "no-store", "x-trace-id": traceId,
        "referrer-policy": "no-referrer",
      } });
      response.cookies.set(ZHIHU_CONNECTION_COOKIE, grant.key, {
        httpOnly: true, sameSite: "lax", secure: true, expires: new Date(grant.expiresAt), path: ZHIHU_STATE_COOKIE_PATH,
      });
    } else {
      const user = await requireCurrentUser();
      const session = request.cookies.get(SESSION_COOKIE)?.value ?? "";
      consumeZhihuRequest(state, user.id, session);
      const token = await exchangeZhihuCodeForToken(code);
      const grant = saveZhihuGrant(user.id, session, token);
      response = new NextResponse(null, { status: 302, headers: {
        location: "/integrations/zhihu", "cache-control": "no-store", "x-trace-id": traceId,
        "referrer-policy": "no-referrer",
      } });
      response.cookies.set(ZHIHU_CONNECTION_COOKIE, grant.key, {
        httpOnly: true, sameSite: "lax", secure: true, expires: new Date(grant.expiresAt), path: ZHIHU_STATE_COOKIE_PATH,
      });
    }
  } catch (error) {
    response = v5JsonError(error, traceId);
  }

  response.cookies.set(ZHIHU_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:" || getZhihuOAuthConfig().redirectUri.startsWith("https:"),
    maxAge: 0,
    path: ZHIHU_STATE_COOKIE_PATH,
  });
  return response;
}
