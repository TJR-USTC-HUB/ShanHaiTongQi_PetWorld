import { NextRequest, NextResponse } from "next/server";
import { handleError, jsonIntegrationError } from "@/app/api/_utils";
import { AUTH_BINDING_COOKIE, getAuthIntentForBrowser } from "@/server/integration/identity-sync";

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const binding = (await import("next/headers")).cookies;
    const value = (await binding()).get(AUTH_BINDING_COOKIE)?.value;
    if (!value) return jsonIntegrationError("FORBIDDEN", "授权意图不属于当前浏览器", 403);
    const data = await getAuthIntentForBrowser(id, value);
    return NextResponse.json({ data, error: null, trace_id: crypto.randomUUID() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
