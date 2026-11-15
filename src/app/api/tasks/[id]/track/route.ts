import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { recordTrackPoints } from "@/server/orders/fulfillment";

const point = z.object({ latitude: z.number().finite(), longitude: z.number().finite(), accuracyM: z.number().finite().nonnegative().optional(), recordedAt: z.string().min(1) }).strict();
const inputSchema = z.union([
  z.object({ points: z.array(point).min(1).max(60) }).strict(),
  z.object({ demo: z.object({ minutes: z.number().finite(), meters: z.number().finite() }).strict() }).strict(),
]);

/** 宠托师遛狗期间上报实时定位点；演示模式可让服务器按约定生成模拟路线。 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const input = inputSchema.parse(await request.json());
    return jsonOk(await recordTrackPoints({ taskId: id, actorId: user.id, ...("points" in input ? { points: input.points } : { demo: input.demo }) }), { status: 201 });
  } catch (error) { return handleError(error); }
}
