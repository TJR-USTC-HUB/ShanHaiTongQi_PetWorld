import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

/** 主人主动放弃/结束这次对话：进入历史会话，下一个需求从新会话开始。只能归档自己的会话。 */
export async function POST(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const result = await prisma.agentSession.updateMany({ where: { id, ownerId: user.id }, data: { phase: "ARCHIVED" } });
    return jsonOk({ archived: result.count === 1 });
  } catch (error) { return handleError(error); }
}
