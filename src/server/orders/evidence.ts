import { Prisma } from "@prisma/client";
import { prisma as defaultPrisma } from "@/server/db";

type Db = typeof defaultPrisma;
export type EvidenceInput = {
  orderId: string; visitId: string; taskId: string; uploaderId: string; captureTokenId?: string;
  idempotencyKey: string; sourceState: string; evidenceRole: string; originalObjectKey: string;
  previewObjectKey: string; sha256: string; byteLength: number;
  capturedAt?: Date; capturedAtSource?: string;
};

/** Preserve every upload. A repeated hash is an explicit review marker; it is
 * never rejected or silently replaced. Network retries use the idempotency
 * key and return the original row. */
export async function recordEvidence(input: EvidenceInput, db: Db = defaultPrisma) {
  const existing = await db.evidenceV13.findUnique({ where: { taskId_idempotencyKey: { taskId: input.taskId, idempotencyKey: input.idempotencyKey } } }).catch(() => null);
  if (existing) return existing;
  // A duplicate marker is meaningful within one order's evidence trail. A
  // hash seen in another customer's order must not leak cross-order linkage.
  const duplicate = await db.evidenceV13.findFirst({ where: { orderId: input.orderId, sha256: input.sha256 }, orderBy: { createdAt: "asc" }, select: { id: true } });
  return db.$transaction(async (tx) => {
    const row = await tx.evidenceV13.create({ data: { ...input, duplicateFlag: Boolean(duplicate), duplicateOfId: duplicate?.id ?? null } });
    if (duplicate) {
      await tx.issueV13.create({ data: { orderId: input.orderId, taskId: input.taskId, type: "DUPLICATE_MEDIA", reason: "检测到相同原始文件哈希，已标记待核实", status: "RESOLVED", resolution: { markerOnly: true } } });
    }
    return row;
  }).catch((error) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return db.evidenceV13.findUniqueOrThrow({ where: { taskId_idempotencyKey: { taskId: input.taskId, idempotencyKey: input.idempotencyKey } } });
    throw error;
  });
}
