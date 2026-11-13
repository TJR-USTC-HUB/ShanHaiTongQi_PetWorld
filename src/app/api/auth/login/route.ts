import { NextRequest } from "next/server";
import { jsonOk, handleError, jsonError } from "@/app/api/_utils";
import { loginSchema } from "@/lib/schemas";
import { loginDemo } from "@/server/auth/demo";
import { prisma } from "@/server/db";
import { createSession } from "@/server/auth/session";
export async function POST(request: NextRequest) {
  try {
    const input = loginSchema.parse(await request.json());
    if (input.demoKey) { const user = await loginDemo(input.demoKey); return jsonOk({ user: { id: user.id, displayName: user.displayName, role: user.role, demoKey: user.demoKey } }); }
    if (!input.phone || input.code !== (process.env.DEV_OTP_CODE ?? "246810")) return jsonError("UNAUTHORIZED", "验证码不正确", 401);
    const user = await prisma.user.upsert({ where: { phone: input.phone }, update: {}, create: { phone: input.phone, displayName: `用户${input.phone.slice(-4)}` } });
    await createSession(user.id); return jsonOk({ user: { id: user.id, displayName: user.displayName, role: user.role } });
  } catch (error) { return handleError(error); }
}
