import { createHash, randomUUID } from "node:crypto";
import { AgentInteractionStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma as defaultPrisma } from "@/server/db";
import { redactAgentValue } from "./coordinator";
import { type AgentStage } from "./tools";

const jsonValue = (value: unknown) => {
  if (value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
};
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
};
export const digestWorkflowValue = (value: unknown) => createHash("sha256").update(stable(value)).digest("hex");

export const workflowMemorySectionSchema = z.object({
  version: z.number().int().positive(),
  data: z.record(z.unknown()),
}).strict();
export const orderAgentMemorySchema = z.object({
  orderId: z.string().min(1),
  version: z.number().int().positive(),
  intake: workflowMemorySectionSchema,
  plan: workflowMemorySectionSchema,
  verification: workflowMemorySectionSchema,
  summary: workflowMemorySectionSchema,
}).strict();
export type OrderAgentMemory = z.infer<typeof orderAgentMemorySchema>;

type Db = typeof defaultPrisma;
const empty = () => ({ version: 1, data: {} });

function mergeMemoryValue(previous: unknown, next: unknown): unknown {
  if (Array.isArray(previous) && Array.isArray(next)) {
    const seen = new Set<string>();
    return [...previous, ...next].filter((item) => {
      const key = stable(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (previous && typeof previous === "object" && !Array.isArray(previous) && next && typeof next === "object" && !Array.isArray(next)) {
    const merged: Record<string, unknown> = { ...(previous as Record<string, unknown>) };
    for (const [key, value] of Object.entries(next as Record<string, unknown>)) merged[key] = key in merged ? mergeMemoryValue(merged[key], value) : value;
    return merged;
  }
  return next;
}

export async function readOrderAgentMemory(orderId: string, db: Db = defaultPrisma): Promise<OrderAgentMemory> {
  let row;
  try {
    row = await db.orderAgentContext.upsert({
      where: { orderId },
      create: { orderId, version: 1, intake: empty(), plan: empty(), verification: empty(), summary: empty() },
      update: {},
    });
  } catch (error) {
    // Two stage triggers may initialize the singleton concurrently.  A
    // unique race means the row already exists; re-read it after the failed
    // autocommit statement rather than surfacing a transient P2002.
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    row = await db.orderAgentContext.findUniqueOrThrow({ where: { orderId } });
  }
  return orderAgentMemorySchema.parse({ orderId: row.orderId, version: row.version, intake: row.intake, plan: row.plan, verification: row.verification, summary: row.summary });
}

export async function updateOrderAgentMemory(input: { orderId: string; stage: AgentStage; section: "intake" | "plan" | "verification" | "summary"; data: Record<string, unknown> }, db: Db = defaultPrisma): Promise<OrderAgentMemory> {
  if ((input.stage === "intake-planning" && !["intake", "plan"].includes(input.section)) || (input.stage === "verification" && input.section !== "verification") || (input.stage === "summary" && input.section !== "summary")) throw new Error("AGENT_MEMORY_STAGE_MISMATCH");
  // Ensure the singleton row exists before opening the read-modify-write
  // transaction.  Two first writers can race on the unique orderId; the
  // losing create is safe to ignore because the winner committed the same
  // empty context row that we lock below.
  try {
    await db.orderAgentContext.upsert({
      where: { orderId: input.orderId },
      create: { orderId: input.orderId, version: 1, intake: empty(), plan: empty(), verification: empty(), summary: empty() },
      update: {},
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
  }
  return db.$transaction((tx) => updateOrderAgentMemoryInTransaction(tx, input));
}

/** Update a section while the caller's business mutation is in the same
 * Prisma transaction. The caller must ensure the singleton context row exists
 * before entering the transaction (the public helper above does that). */
export async function updateOrderAgentMemoryInTransaction(tx: Prisma.TransactionClient, input: { orderId: string; stage: AgentStage; section: "intake" | "plan" | "verification" | "summary"; data: Record<string, unknown> }): Promise<OrderAgentMemory> {
  if ((input.stage === "intake-planning" && !["intake", "plan"].includes(input.section)) || (input.stage === "verification" && input.section !== "verification") || (input.stage === "summary" && input.section !== "summary")) throw new Error("AGENT_MEMORY_STAGE_MISMATCH");
  const safe = redactAgentValue(input.data);
  // PostgreSQL row locking makes the read-modify-write monotonic even when
  // intake and verification triggers arrive concurrently.
  await tx.$queryRaw`SELECT "id" FROM "public"."OrderAgentContext" WHERE "orderId" = ${input.orderId} FOR UPDATE`;
  const base = await tx.orderAgentContext.findUniqueOrThrow({ where: { orderId: input.orderId } });
  const nextVersion = base.version + 1;
  const previousSection = base[input.section] && typeof base[input.section] === "object" ? base[input.section] as Record<string, unknown> : {};
  const previousData = previousSection.data && typeof previousSection.data === "object" && !Array.isArray(previousSection.data) ? previousSection.data : {};
  const nextSection = { version: nextVersion, data: mergeMemoryValue(previousData, safe) as Record<string, unknown> };
  const updated = await tx.orderAgentContext.update({ where: { orderId: input.orderId }, data: { version: nextVersion, [input.section]: jsonValue(nextSection) } });
  return orderAgentMemorySchema.parse({ orderId: updated.orderId, version: updated.version, intake: updated.intake, plan: updated.plan, verification: updated.verification, summary: updated.summary });
}

export async function createAgentRun(input: { orderId: string; stage: AgentStage; trigger: string; skillVersionHash: string; memoryVersion: number; modelMode: "model" | "rule"; status?: string; traceId?: string; degraded?: boolean; steps?: number }, db: Db = defaultPrisma) {
  return db.agentRun.create({ data: { orderId: input.orderId, stage: input.stage, trigger: input.trigger, skillVersionHash: input.skillVersionHash, memoryVersion: input.memoryVersion, modelMode: input.modelMode, status: input.status ?? "RUNNING", traceId: input.traceId ?? randomUUID(), degraded: input.degraded ?? false, steps: input.steps ?? 0 } });
}

export async function finishAgentRun(id: string, input: { status: string; steps: number; degraded: boolean; modelMode?: "model" | "rule" }, db: Db = defaultPrisma) {
  return db.agentRun.update({ where: { id }, data: { status: input.status, steps: input.steps, degraded: input.degraded, ...(input.modelMode ? { modelMode: input.modelMode } : {}) } });
}

export async function recordAgentToolCall(input: { orderId: string; runId?: string; stage: AgentStage; toolName: string; input: unknown; output?: unknown; durationMs?: number; isError?: boolean; degraded?: boolean; traceId: string }, db: Db = defaultPrisma) {
  const safeInput = redactAgentValue(input.input);
  const safeOutput = input.output === undefined ? undefined : redactAgentValue(input.output);
  return db.agentToolCall.create({ data: { orderId: input.orderId, runId: input.runId, stage: input.stage, toolName: input.toolName, inputDigest: digestWorkflowValue(safeInput), outputDigest: safeOutput === undefined ? undefined : digestWorkflowValue(safeOutput), inputRedacted: jsonValue(safeInput), outputRedacted: safeOutput === undefined ? undefined : jsonValue(safeOutput), durationMs: input.durationMs, isError: input.isError ?? false, degraded: input.degraded ?? false, traceId: input.traceId } });
}

export async function createAgentInteraction(input: { orderId: string; actorId: string; stage: AgentStage; toolName: string; audience: "OWNER" | "SITTER"; input: Record<string, unknown>; expiresAt?: Date; idempotencyKey?: string }, db: Db = defaultPrisma) {
  // Only one user-facing request may be pending for an order/person at a
  // time.  A request_photo for a different task is still a distinct logical
  // permission after the previous one has been answered, so resolved rows are
  // compared by a narrow scope below.
  const activeKey = `${input.orderId}:${input.actorId}`;
  const scope = digestWorkflowValue({ toolName: input.toolName, input: redactAgentValue(input.input) });
  const now = new Date();
  await db.agentInteraction.updateMany({ where: { activeKey, status: "PENDING", expiresAt: { lte: now } }, data: { status: "EXPIRED", activeKey: null, respondedAt: now } });
  const existing = await db.agentInteraction.findFirst({ where: { activeKey, status: "PENDING", expiresAt: { gt: now } } });
  if (existing) return existing;
  const resolvedRows = await db.agentInteraction.findMany({ where: { orderId: input.orderId, actorId: input.actorId, toolName: input.toolName, status: { in: ["ACCEPTED", "DECLINED", "CANCELLED", "EXPIRED"] } }, orderBy: { createdAt: "desc" }, take: 20 });
  const resolved = resolvedRows.find((row) => digestWorkflowValue({ toolName: row.toolName, input: redactAgentValue(row.input) }) === scope);
  if (resolved) return resolved;
  try {
    return await db.agentInteraction.create({ data: { orderId: input.orderId, actorId: input.actorId, stage: input.stage, toolName: input.toolName, audience: input.audience, input: jsonValue(redactAgentValue(input.input)), activeKey, idempotencyKey: input.idempotencyKey, expiresAt: input.expiresAt ?? new Date(now.getTime() + 5 * 60_000) } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const row = await db.agentInteraction.findFirst({ where: { activeKey, status: "PENDING" } });
      if (row) return row;
    }
    throw error;
  }
}

export async function respondAgentInteraction(input: { id: string; actorId: string; action: "accept" | "decline" | "cancel"; result?: Record<string, unknown>; idempotencyKey?: string }, db: Db = defaultPrisma) {
  const now = new Date();
  return db.$transaction(async (tx) => {
    const row = await tx.agentInteraction.findUnique({ where: { id: input.id } });
    if (!row || row.actorId !== input.actorId) throw new Error("AGENT_INTERACTION_FORBIDDEN");
    if (row.status === AgentInteractionStatus.PENDING && row.expiresAt <= now) {
      return tx.agentInteraction.update({ where: { id: row.id }, data: { status: AgentInteractionStatus.EXPIRED, activeKey: null, respondedAt: now } });
    }
    if (row.status !== AgentInteractionStatus.PENDING) return row;
    const status = input.action === "accept" ? AgentInteractionStatus.ACCEPTED : input.action === "decline" ? AgentInteractionStatus.DECLINED : AgentInteractionStatus.CANCELLED;
    return tx.agentInteraction.update({ where: { id: row.id }, data: { status, activeKey: null, respondedAt: now, idempotencyKey: input.idempotencyKey ?? row.idempotencyKey, result: jsonValue(redactAgentValue({ action: input.action, ...(input.result ?? {}) })) } });
  });
}

export async function expireAgentInteractions(db: Db = defaultPrisma) {
  return db.agentInteraction.updateMany({ where: { status: "PENDING", expiresAt: { lte: new Date() } }, data: { status: "EXPIRED", activeKey: null, respondedAt: new Date() } });
}
