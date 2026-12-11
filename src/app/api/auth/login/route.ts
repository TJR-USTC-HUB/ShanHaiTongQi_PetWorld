import { NextRequest, NextResponse } from "next/server";
import { jsonOk, handleError, jsonError } from "@/app/api/_utils";
import { loginSchema } from "@/lib/schemas";
import { safeLoginReturn } from "@/lib/auth-navigation";
import { loginDemo } from "@/server/auth/demo";
import { loginWithPhone } from "@/server/auth/phone-login";

function wantsForm(request: NextRequest): boolean {
  const type = request.headers.get("content-type") ?? "";
  return type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data");
}

/** 相对 303，避免 cpolar 改写 Host 后拼出 localhost 绝对地址。 */
function redirectTo(location: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

function formErrorTarget(returnTo: string, code: "invalid" | "code" | "inactive" | "unavailable"): string {
  return `/login?loginError=${code}&next=${encodeURIComponent(returnTo)}`;
}

async function handleFormSubmit(request: NextRequest): Promise<NextResponse> {
  let entries: FormData | null = null;
  try {
    entries = await request.formData();
  } catch {
    entries = null;
  }
  if (!entries) return redirectTo(formErrorTarget("/mobile/home", "invalid"));

  const rawNext = entries.get("next");
  const returnTo = safeLoginReturn(typeof rawNext === "string" ? rawNext : null, "/mobile/home");
  const rawPhone = entries.get("phone");
  const rawCode = entries.get("code");
  const phone = typeof rawPhone === "string" ? rawPhone : undefined;
  const code = typeof rawCode === "string" ? rawCode : undefined;

  try {
    const result = await loginWithPhone(phone, code);
    if (!result.ok) {
      const target =
        result.code === "INVALID_INPUT" ? "invalid" : result.code === "FORBIDDEN" ? "inactive" : "code";
      return redirectTo(formErrorTarget(returnTo, target));
    }
    return redirectTo(returnTo);
  } catch {
    return redirectTo(formErrorTarget(returnTo, "unavailable"));
  }
}

export async function POST(request: NextRequest) {
  if (wantsForm(request)) return handleFormSubmit(request);
  try {
    const input = loginSchema.parse(await request.json());
    if (input.demoKey) { const user = await loginDemo(input.demoKey); return jsonOk({ user: { id: user.id, displayName: user.displayName, role: user.role, demoKey: user.demoKey } }); }
    const result = await loginWithPhone(input.phone, input.code);
    if (!result.ok) return jsonError(result.code, result.message, result.status);
    return jsonOk({ user: { id: result.user.id, displayName: result.user.displayName, role: result.user.role } });
  } catch (error) { return handleError(error); }
}
