import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
export async function GET() { try { const user = await requireCurrentUser(); if (user.role !== "ADMIN") return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "只有管理员可以查看工单" } }), { status: 403, headers: { "content-type": "application/json" } }); return jsonOk({ issues: await prisma.issueV13.findMany({ include: { order: { select: { id: true, status: true } }, task: { select: { id: true, title: true } } }, orderBy: { updatedAt: "desc" }, take: 200 }) }); } catch (error) { return handleError(error); } }
