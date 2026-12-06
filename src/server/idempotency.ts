import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";

type IdempotentResponse<T> = { statusCode: number; responseBody: T };
type IdempotentOptions<T> = {
  userId: string;
  key?: string | null;
  route: string;
  body: unknown;
  handler: (db: Prisma.TransactionClient) => Promise<IdempotentResponse<T>>;
};

const TTL_MS = 24 * 60 * 60 * 1000;

export async function runIdempotent<T>({ userId, key, route, body, handler }: IdempotentOptions<T>) {
  if (key == null) return prisma.$transaction(handler);

  const requestHash = createHash("sha256").update(route + JSON.stringify(body)).digest("hex");
  const lockKey = createHash("sha256").update(JSON.stringify([userId, key])).digest().readBigInt64BE();
  return prisma.$transaction(async (tx) => {
    // Use the handler's transaction client for writes that must commit with the cached response.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;
    const where = { userId_key: { userId, key } };
    const record = await tx.idempotencyRecord.findUnique({ where });
    if (record && record.expiresAt > new Date()) {
      if (record.requestHash !== requestHash) {
        throw new V5ApiError("IDEMPOTENCY_KEY_REUSED", "该幂等键已用于其他请求", 409);
      }
      return { statusCode: record.statusCode, responseBody: record.responseBody as T };
    }

    const result = await handler(tx);
    const data = {
      route,
      requestHash,
      statusCode: result.statusCode,
      responseBody: result.responseBody == null
        ? Prisma.JsonNull
        : JSON.parse(JSON.stringify(result.responseBody)) as Prisma.InputJsonValue,
      expiresAt: new Date(Date.now() + TTL_MS),
    };
    if (record) await tx.idempotencyRecord.update({ where, data });
    else await tx.idempotencyRecord.create({ data: { userId, key, ...data } });
    return result;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
