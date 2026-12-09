import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { handleError, jsonError } from "@/app/api/_utils";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const media = await prisma.media.findUnique({ where: { id } });
    if (!media) return jsonError("NOT_FOUND", "照片不存在", 404);
    if (media.ownerId !== user.id) {
      const visit = await prisma.visit.findFirst({ where: { mediaIds: { has: id } }, select: { booking: { select: { ownerId: true, providerId: true, status: true } } } });
      const booking = visit?.booking;
      const provider = booking ? await prisma.providerProfile.findFirst({ where: { id: booking.providerId, userId: user.id, status: "approved" }, select: { id: true } }) : null;
      const complaint = await prisma.complaint.findFirst({ where: { AND: [{ OR: [{ complainantUserId: user.id }, { respondentUserId: user.id }] }, { OR: [{ mediaIds: { array_contains: [id] } }, { messages: { some: { internal: false, mediaIds: { array_contains: [id] } } } }] }] }, select: { id: true } });
      const allowed = complaint || booking && ["confirmed", "in_service", "completed"].includes(booking.status) && (booking.ownerId === user.id || provider);
      if (!allowed) return jsonError("FORBIDDEN", "你无权查看这张照片", 403);
    }
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
    const filePath = path.resolve(root, media.storageKey);
    if (!filePath.startsWith(`${root}${path.sep}`)) return jsonError("NOT_FOUND", "照片不存在", 404);
    const file = await readFile(filePath);
    return new NextResponse(file, { headers: { "content-type": media.mimeType, "cache-control": "private, max-age=60" } });
  } catch (error) { return handleError(error); }
}
