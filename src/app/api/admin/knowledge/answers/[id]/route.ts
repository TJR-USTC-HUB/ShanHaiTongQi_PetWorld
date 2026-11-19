import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { reviewAnswer } from "@/server/knowledge/store";

const schema = z.object({ decision: z.enum(["APPROVE", "CORRECT", "DISCARD"]), correctedText: z.string().max(1000).optional(), note: z.string().max(500).optional() });

/** 兽医审核模型回答：通过、改写、丢弃（用于导出训练数据）。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const { id } = await context.params;
    const input = schema.parse(await request.json());
    return jsonOk({ answer: await reviewAnswer({ answerId: id, reviewer: admin, ...input }) });
  } catch (error) { return handleError(error); }
}
