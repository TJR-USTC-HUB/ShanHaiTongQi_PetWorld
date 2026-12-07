import { jsonOk, jsonError } from "@/app/api/_utils";
import { getCurrentUser } from "@/server/auth/session";
export async function GET() { const user = await getCurrentUser(); if (!user) return jsonError("UNAUTHORIZED", "请先登录", 401); return jsonOk({ user: { id: user.id, displayName: user.displayName, avatarUrl: user.avatarUrl, role: user.role, demoKey: user.demoKey } }); }
