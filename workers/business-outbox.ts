import { prisma as defaultPrisma } from "@/server/db";

type Db = typeof defaultPrisma;
export type BusinessOutboxItem = Awaited<ReturnType<typeof defaultPrisma.businessOutbox.findFirst>>;
export type OutboxHandler = (item: NonNullable<BusinessOutboxItem>) => Promise<void>;

export async function leaseBusinessOutbox(input: { owner: string; limit?: number; leaseSeconds?: number; db?: Db }) {
  const db = input.db ?? defaultPrisma;
  const now = new Date();
  const until = new Date(now.getTime() + (input.leaseSeconds ?? 60) * 1000);
  const candidates = await db.businessOutbox.findMany({
    where: { nextAttemptAt: { lte: now }, OR: [{ status: "PENDING" }, { status: "PROCESSING", leaseUntil: { lt: now } }] },
    orderBy: { nextAttemptAt: "asc" }, take: input.limit ?? 10,
  });
  const leased = [];
  for (const candidate of candidates) {
    const result = await db.businessOutbox.updateMany({ where: { id: candidate.id, OR: [{ status: "PENDING" }, { status: "PROCESSING", leaseUntil: { lt: now } }] }, data: { status: "PROCESSING", leaseOwner: input.owner, leaseUntil: until } });
    if (result.count === 1) leased.push(await db.businessOutbox.findUniqueOrThrow({ where: { id: candidate.id } }));
  }
  return leased;
}

export async function markBusinessOutboxDone(id: string, owner: string, db: Db = defaultPrisma) {
  return db.businessOutbox.updateMany({ where: { id, status: "PROCESSING", leaseOwner: owner }, data: { status: "DONE", leaseOwner: null, leaseUntil: null, completedAt: new Date(), lastErrorCode: null } });
}

export async function markBusinessOutboxFailed(id: string, owner: string, errorCode: string, input: { maxAttempts?: number; db?: Db } = {}) {
  const db = input.db ?? defaultPrisma;
  const current = await db.businessOutbox.findUnique({ where: { id } });
  if (!current || current.status !== "PROCESSING" || current.leaseOwner !== owner) return { status: "IGNORED" as const };
  const nextAttemptCount = current.attemptCount + 1;
  const maxAttempts = input.maxAttempts ?? 12;
  if (nextAttemptCount >= maxAttempts) {
    await db.businessOutbox.update({ where: { id }, data: { status: "DEAD_LETTER", attemptCount: nextAttemptCount, leaseOwner: null, leaseUntil: null, lastErrorCode: errorCode } });
    return { status: "DEAD_LETTER" as const };
  }
  const delaySeconds = Math.min(3600, 5 * (2 ** Math.min(nextAttemptCount - 1, 8)));
  await db.businessOutbox.update({ where: { id }, data: { status: "PENDING", attemptCount: nextAttemptCount, nextAttemptAt: new Date(Date.now() + delaySeconds * 1000), leaseOwner: null, leaseUntil: null, lastErrorCode: errorCode } });
  return { status: "PENDING" as const };
}

export async function runBusinessOutboxOnce(input: { owner: string; limit?: number; leaseSeconds?: number; maxAttempts?: number; handler: OutboxHandler; db?: Db }) {
  const db = input.db ?? defaultPrisma;
  const items = await leaseBusinessOutbox({ owner: input.owner, limit: input.limit, leaseSeconds: input.leaseSeconds, db });
  const results: Array<{ id: string; status: "DONE" | "PENDING" | "DEAD_LETTER" | "FAILED" }> = [];
  for (const item of items) {
    try {
      await input.handler(item);
      await markBusinessOutboxDone(item.id, input.owner, db);
      results.push({ id: item.id, status: "DONE" });
    } catch (error) {
      const code = error instanceof Error ? error.name || "HANDLER_FAILED" : "HANDLER_FAILED";
      const outcome = await markBusinessOutboxFailed(item.id, input.owner, code, { maxAttempts: input.maxAttempts, db });
      results.push({ id: item.id, status: outcome.status === "DEAD_LETTER" ? "DEAD_LETTER" : outcome.status === "PENDING" ? "PENDING" : "FAILED" });
    }
  }
  return results;
}

/** Single-shot CLI entry point. Deployment should invoke this from a scheduler. */
if (process.argv[1]?.endsWith("business-outbox.ts")) {
  const owner = process.env.OUTBOX_WORKER_ID ?? `worker-${process.pid}`;
  runBusinessOutboxOnce({ owner, handler: async () => undefined }).then((result) => {
    console.log(JSON.stringify({ processed: result.length, result }));
  }).catch((error) => { console.error(error); process.exitCode = 1; });
}
