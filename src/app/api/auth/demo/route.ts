import { NextRequest } from "next/server";
import { jsonOk, handleError } from "@/app/api/_utils";
import { loginDemo } from "@/server/auth/demo";
import { demoKeySchema } from "@/lib/schemas";
export async function POST(request: NextRequest) { try { const body = await request.json(); const demoKey = demoKeySchema.parse(body.demoKey); const user = await loginDemo(demoKey); return jsonOk({ user: { id: user.id, displayName: user.displayName, role: user.role, demoKey: user.demoKey } }); } catch (error) { return handleError(error); } }
