import { randomBytes, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireCurrentUser, v5JsonError } from "@/lib/auth/guard";
import { cookies } from "next/headers";
import { SESSION_COOKIE } from "@/server/auth/session";
import { rememberZhihuRequest } from "@/server/auth/zhihu-session";
import {
  buildZhihuAuthorizeUrl,
  getZhihuOAuthConfig,
  ZHIHU_STATE_COOKIE,
  ZHIHU_STATE_COOKIE_PATH,
} from "@/server/auth/zhihu-oauth";

export async function GET(request: Request) {
  const traceId = randomUUID();
  try {
    const state = randomBytes(32).toString("hex");
    const url = buildZhihuAuthorizeUrl(state);
    const user = await requireCurrentUser();
    const session = (await cookies()).get(SESSION_COOKIE)?.value ?? "";
    rememberZhihuRequest(state, user.id, session);
    const response = NextResponse.redirect(url, {
      status: 302,
      headers: { "cache-control": "no-store", "x-trace-id": traceId },
    });
    response.cookies.set(ZHIHU_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: new URL(request.url).protocol === "https:" || getZhihuOAuthConfig().redirectUri.startsWith("https:"),
      maxAge: 600,
      path: ZHIHU_STATE_COOKIE_PATH,
    });
    return response;
  } catch (error) {
    return v5JsonError(error, traceId);
  }
}
