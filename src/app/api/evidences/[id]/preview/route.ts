import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { handleError, jsonError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getEvidenceForActor } from "@/server/orders/fulfillment";

/** Serve the private, watermarked evidence preview to an order participant. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const evidence = await getEvidenceForActor(id, user.id);
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
    const filePath = path.resolve(root, evidence.previewObjectKey);
    if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) return jsonError("NOT_FOUND", "照片不存在", 404);
    const file = await readFile(filePath);
    return new NextResponse(file, { headers: { "content-type": "image/webp", "cache-control": "private, max-age=60" } });
  } catch (error) {
    return handleError(error);
  }
}
