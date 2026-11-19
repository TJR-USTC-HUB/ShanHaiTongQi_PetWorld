import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { handleKnowledgeSignal } from "@/server/knowledge/store";

const schema = z.object({ action: z.enum(["DRAFT", "DISMISS"]) });

/** 信号处理：起草卡片（草稿，等兽医审核）或忽略。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id } = await context.params;
    const input = schema.parse(await request.json());
    return jsonOk(await handleKnowledgeSignal({ signalId: id, reviewer: admin, action: input.action }));
  } catch (error) { return handleError(error); }
}
