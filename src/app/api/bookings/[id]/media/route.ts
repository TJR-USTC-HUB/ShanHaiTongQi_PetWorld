import { NextRequest } from "next/server";
import { jsonError, jsonOk, handleError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getBookingForUser } from "@/server/service";
import { storeImage } from "@/server/media";

/** Store a private visit photo for the assigned provider; the owner-only F0 media route remains unchanged. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const booking = await getBookingForUser(id, user.id);
    if (booking.ownerId === user.id || !["confirmed", "in_service"].includes(booking.status)) return jsonError("FORBIDDEN", "只有已接受订单的照护者可以上传现场照片", 403);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return jsonError("INVALID_INPUT", "请提供图片", 400);
    const media = await storeImage({ buffer: Buffer.from(await file.arrayBuffer()), mimeType: file.type, ownerId: user.id, petId: booking.petId });
    return jsonOk({ media }, { status: 201 });
  } catch (error) { return handleError(error); }
}
