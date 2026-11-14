import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { approveProductContract, draftProductContract } from "@/server/orders/product-system";

const schema = z.object({ action: z.enum(["draft", "approve"]), contractId: z.string().min(1).optional() }).strict();
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser(); const { id } = await context.params; const input = schema.parse(await request.json());
    if (input.action === "draft") return jsonOk(await draftProductContract(id, user.id), { status: 201 });
    if (!input.contractId) throw new z.ZodError([{ code: "custom", path: ["contractId"], message: "缺少协议编号" }]);
    return jsonOk(await approveProductContract(input.contractId, user.id));
  } catch (error) { return handleError(error); }
}
