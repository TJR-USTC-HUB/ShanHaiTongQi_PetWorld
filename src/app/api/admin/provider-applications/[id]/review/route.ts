import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { reviewProviderApplication } from "@/server/providers";

const reviewSchema = z.object({ status: z.enum(["approved", "rejected"]), reviewReason: z.string().trim().max(500).default("") });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    if (user.role !== "ADMIN") return jsonError("FORBIDDEN", "只有管理员可以审核资料", 403);
    const input = reviewSchema.parse(await request.json());
    if (input.status === "rejected" && !input.reviewReason) return jsonError("INVALID_INPUT", "拒绝时请填写原因", 400);
    const { id } = await context.params;
    const application = await reviewProviderApplication(id, user.id, input.status, input.reviewReason);
    return jsonOk({ application: { id: application.id, status: application.status, reviewReason: application.reviewReason } });
  } catch (error) { return handleError(error); }
}
