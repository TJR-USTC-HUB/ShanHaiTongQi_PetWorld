import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { handleError } from "@/app/api/_utils";
import { AUTH_BINDING_COOKIE, AUTH_VERIFIER_COOKIE, authCookieOptions, createAuthIntent } from "@/server/integration/identity-sync";

const inputSchema = z.object({ returnRouteKey: z.string().trim().min(1).max(80).optional() }).default({});

export async function POST(request: NextRequest) {
  try {
    const input = inputSchema.parse(await request.json().catch(() => ({})));
    const result = await createAuthIntent(input);
    const response = NextResponse.json({
      data: {
        intentId: result.row.id,
        status: result.gatewayIntent.status,
        launchUrl: result.gatewayIntent.launchUrl,
        expiresAt: result.gatewayIntent.expiresAt,
        channelId: result.gatewayIntent.channelId,
        returnRouteKey: result.gatewayIntent.returnRouteKey,
        demoMode: !process.env.WECHAT_GATEWAY_BASE_URL,
      },
      error: null,
      trace_id: crypto.randomUUID(),
    }, { status: 201, headers: { "cache-control": "no-store" } });
    const options = authCookieOptions(result.row.expiresAt);
    response.cookies.set(AUTH_BINDING_COOKIE, result.browserBinding, options);
    response.cookies.set(AUTH_VERIFIER_COOKIE, result.verifier, options);
    return response;
  } catch (error) { return handleError(error); }
}
