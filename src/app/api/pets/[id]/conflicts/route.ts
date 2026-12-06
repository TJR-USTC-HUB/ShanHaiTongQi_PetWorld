import { randomUUID } from "node:crypto";

import { requireCurrentUser, assertOwner, v5JsonOk, v5JsonError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id } = await params;
    await assertOwner(id, user.id);
    return v5JsonOk(await prisma.conflictInbox.findMany({ where: { petId: id, status: "OPEN" }, orderBy: { createdAt: "desc" } }), traceId);
  } catch (error) { return v5JsonError(error, traceId); }
}
