import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleError, jsonIntegrationError } from "@/app/api/_utils";
import { createSession } from "@/server/auth/session";
import { AUTH_BINDING_COOKIE, AUTH_VERIFIER_COOKIE, consumeAuthIntent } from "@/server/integration/identity-sync";

const consumeSchema = z.object({ verifier: z.string().min(43).max(512).optional(), idempotencyKey: z.string().trim().min(8).max(128) });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const body = consumeSchema.parse(await request.json());
    const jar = (await import("next/headers")).cookies;
    const cookies = await jar();
    const browserBinding = cookies.get(AUTH_BINDING_COOKIE)?.value;
    const verifier = body.verifier ?? cookies.get(AUTH_VERIFIER_COOKIE)?.value;
    if (!browserBinding || !verifier) return jsonIntegrationError("FORBIDDEN", "授权浏览器绑定已失效，请重新开始微信登录", 403);
    const result = await consumeAuthIntent({ intentId: id, browserBinding, verifier, idempotencyKey: body.idempotencyKey });
    await createSession(result.localUserId);
    const response = NextResponse.json({ data: { userId: result.localUserId, authResultId: result.authResultId, demoMode: !process.env.WECHAT_GATEWAY_BASE_URL }, error: null, trace_id: crypto.randomUUID() }, { headers: { "cache-control": "no-store" } });
    response.cookies.delete(AUTH_BINDING_COOKIE);
    response.cookies.delete(AUTH_VERIFIER_COOKIE);
    return response;
  } catch (error) { return handleError(error); }
}
