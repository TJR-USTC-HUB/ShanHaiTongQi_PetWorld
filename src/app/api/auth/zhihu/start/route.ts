import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { v5JsonError } from "@/lib/auth/guard";
import { safeLoginReturn } from "@/lib/auth-navigation";
import { cookies } from "next/headers";
import { getCurrentUser, SESSION_COOKIE } from "@/server/auth/session";
import { rememberZhihuLoginRequest, rememberZhihuRequest } from "@/server/auth/zhihu-session";
import {
  buildZhihuAuthorizeUrl,
  getZhihuOAuthConfig,
  ZHIHU_STATE_COOKIE,
  ZHIHU_STATE_COOKIE_PATH,
} from "@/server/auth/zhihu-oauth";

export async function GET(request: Request) {
  const traceId = randomUUID();
  try {
    const reqUrl = new URL(request.url);
    const mode = reqUrl.searchParams.get("mode");
    const nextPath = safeLoginReturn(reqUrl.searchParams.get("next"), "/mobile/home");
    const state = randomBytes(32).toString("hex");
    const url = buildZhihuAuthorizeUrl(state);
    const user = await getCurrentUser();
    const session = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    if (mode !== "login" && user && session) {
      rememberZhihuRequest(state, user.id, session);
    } else {
      rememberZhihuLoginRequest(state, nextPath);
    }
    const response = NextResponse.redirect(url, {
      status: 302,
      headers: { "cache-control": "no-store", "x-trace-id": traceId },
    });
    response.cookies.set(ZHIHU_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: reqUrl.protocol === "https:" || getZhihuOAuthConfig().redirectUri.startsWith("https:"),
      maxAge: 600,
      path: ZHIHU_STATE_COOKIE_PATH,
    });
    return response;
  } catch (error) {
    return v5JsonError(error, traceId);
  }
}
