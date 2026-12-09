import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { verifyTaskForAdmin } from "@/server/orders/fulfillment";
import { OrderError } from "@/server/orders/state-machine";
import { AdminAuthError } from "./auth";
import { recordAdminAction } from "./audit";

const KIND = "ADMIN_TASK_REVERIFY";
const LEASE_MS = 10 * 60 * 1000;
const inputSchema = z.object({ orderId: z.string().min(1), taskId: z.string().min(1), reason: z.string().trim().min(3).max(500), clientKey: z.string().regex(/^[A-Za-z0-9_:\-]{8,100}$/) }).strict();
const resultSchema = z.object({ jobId: z.string(), verification: z.object({ id: z.string(), version: z.number().int().positive(), fulfillmentState: z.string(), reason: z.string().nullable() }), replay: z.boolean() });
export type AdminTaskReverifyResult = z.infer<typeof resultSchema>;
export type AdminTaskReverifyRead = {
  orderId: string; taskId: string; canReverify: boolean; blockedReason: string | null;
  runs: Array<{ jobId: string; status: string; reason: string; createdAt: string; updatedAt: string; verificationId?: string; error?: string; retryKey?: string }>;
};

async function assertFreshAdmin(adminId: string, db: Prisma.TransactionClient = prisma) {
  const admin = await db.adminAccount.findUnique({ where: { id: adminId }, select: { status: true, role: true } });
  if (!admin || admin.status !== "ACTIVE" || !["SUPER", "SUPPORT"].includes(admin.role)) throw new AdminAuthError("FORBIDDEN", "当前后台账号没有任务重验权限", 403);
}

async function capability(orderId: string, taskId: string, db: Prisma.TransactionClient = prisma): Promise<string | null> {
  const [task, accepted] = await Promise.all([
    db.taskV13.findFirst({ where: { id: taskId, orderId }, select: { fulfillmentState: true, order: { select: { status: true } } } }),
    db.reportV13.count({ where: { orderId, status: "ACCEPTED" } }),
  ]);
  if (!task) throw new V5ApiError("NOT_FOUND", "该订单下不存在此任务", 404);
  if (!["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING"].includes(task.order.status)) return "订单已结束或尚未开始履约，不能重新核验";
  if (task.fulfillmentState === "HUMAN_CONFIRMED") return "主人已确认本任务，不能用后台重验覆盖其结论";
  return accepted ? "报告已验收，请通过售后处理，不改写原核验" : null;
}

export async function readAdminTaskReverify(adminId: string, orderId: string, taskId: string): Promise<AdminTaskReverifyRead> {
  await assertFreshAdmin(adminId);
  const blockedReason = await capability(orderId, taskId);
  const jobs = await prisma.dataMaintenanceJob.findMany({
    where: { kind: KIND, createdByAdminId: adminId, AND: [{ input: { path: ["orderId"], equals: orderId } }, { input: { path: ["taskId"], equals: taskId } }] },
    orderBy: { createdAt: "desc" }, take: 10,
    select: { id: true, status: true, input: true, result: true, createdAt: true, updatedAt: true },
  });
  return { orderId, taskId, canReverify: !blockedReason, blockedReason, runs: jobs.flatMap(job => {
    const input = inputSchema.safeParse(job.input);
    if (!input.success) return [];
    const result = resultSchema.safeParse(job.result);
    return [{ jobId: job.id, status: job.status, reason: input.data.reason, createdAt: job.createdAt.toISOString(), updatedAt: job.updatedAt.toISOString(),
      ...(result.success ? { verificationId: result.data.verification.id } : {}),
      ...(job.status === "FAILED" ? { error: "重验未完成，可以按原事项重试", retryKey: input.data.clientKey } : {}),
      ...(job.status === "EXECUTING" && Date.now() - job.updatedAt.getTime() >= LEASE_MS ? { error: "执行已超时，可恢复原事项", retryKey: input.data.clientKey } : {}),
    }];
  }) };
}

export async function executeAdminTaskReverify(raw: { adminId: string; orderId: string; taskId: string; reason: string; requestKey: string }): Promise<AdminTaskReverifyResult> {
  const input = inputSchema.parse({ orderId: raw.orderId, taskId: raw.taskId, reason: raw.reason, clientKey: raw.requestKey });
  const requestKey = `${KIND}:${createHash("sha256").update(JSON.stringify([raw.adminId, input.clientKey])).digest("hex")}`;
  const lease = randomUUID();
  const claim = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`task-reverify:${input.orderId}:${input.taskId}`}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${requestKey}))`;
    await assertFreshAdmin(raw.adminId, tx);
    const prior = await tx.dataMaintenanceJob.findUnique({ where: { requestKey } });
    if (prior) {
      if (prior.kind !== KIND || prior.createdByAdminId !== raw.adminId || JSON.stringify(inputSchema.parse(prior.input)) !== JSON.stringify(input)) throw new V5ApiError("CONFLICT", "该请求编号已用于其他内容", 409);
      if (prior.status === "SUCCEEDED") return { replay: resultSchema.parse(prior.result), jobId: prior.id };
      if (prior.status === "EXECUTING" && Date.now() - prior.updatedAt.getTime() < LEASE_MS) throw new V5ApiError("CONFLICT", "该重验正在进行，请稍后刷新结果", 409);
      if (!["FAILED", "EXECUTING"].includes(prior.status)) throw new V5ApiError("CONFLICT", "该请求状态无法恢复，请核对记录", 409);
    }
    // Prevent starting a second concurrent round for the same task while another
    // unexpired EXECUTING job is still within the 10-minute recovery lease.
    const activeOther = await tx.dataMaintenanceJob.findFirst({
      where: {
        kind: KIND,
        status: "EXECUTING",
        updatedAt: { gt: new Date(Date.now() - LEASE_MS) },
        ...(prior ? { id: { not: prior.id } } : {}),
        AND: [{ input: { path: ["orderId"], equals: input.orderId } }, { input: { path: ["taskId"], equals: input.taskId } }],
      },
      select: { id: true },
    });
    if (activeOther) throw new V5ApiError("CONFLICT", "该任务已有正在进行中的重验请求，请稍后刷新结果", 409);
    const blocked = await capability(input.orderId, input.taskId, tx);
    if (blocked) throw new V5ApiError("CONFLICT", blocked, 409);
    const preview = { lease, startedAt: new Date().toISOString() };
    const job = prior
      ? await tx.dataMaintenanceJob.update({ where: { id: prior.id }, data: { status: "EXECUTING", preview, result: Prisma.DbNull } })
      : await tx.dataMaintenanceJob.create({ data: { kind: KIND, status: "EXECUTING", createdByAdminId: raw.adminId, requestKey, input, preview } });
    await recordAdminAction({ adminId: raw.adminId, action: "TASK_REVERIFY_STARTED", targetType: "TASK", targetId: input.taskId, detail: { orderId: input.orderId, jobId: job.id, reason: input.reason, retry: Boolean(prior) } }, tx);
    return { replay: null, jobId: job.id };
  });
  if (claim.replay) return { ...claim.replay, replay: true };
  let verification: Awaited<ReturnType<typeof verifyTaskForAdmin>>;
  try {
    verification = await verifyTaskForAdmin({ taskId: input.taskId, orderId: input.orderId, adminId: raw.adminId, reason: input.reason, requestKey: claim.jobId });
  } catch (error) {
    await prisma.$transaction(async tx => {
      const changed = await tx.dataMaintenanceJob.updateMany({ where: { id: claim.jobId, status: "EXECUTING", preview: { path: ["lease"], equals: lease } }, data: { status: "FAILED", result: { error: "重验未完成，请按原事项重试" } } });
      if (changed.count) await recordAdminAction({ adminId: raw.adminId, action: "TASK_REVERIFY_FAILED", targetType: "TASK", targetId: input.taskId, detail: { orderId: input.orderId, jobId: claim.jobId, reason: input.reason } }, tx);
    });
    if (error instanceof OrderError || error instanceof AdminAuthError || error instanceof V5ApiError) throw error;
    throw new V5ApiError("REVERIFY_FAILED", "重新核验未完成，请按原事项重试", 502);
  }
  const result: AdminTaskReverifyResult = { jobId: claim.jobId, verification: { id: verification.id, version: verification.version, fulfillmentState: verification.fulfillmentState, reason: verification.reason }, replay: false };
  await prisma.$transaction(async tx => {
    const changed = await tx.dataMaintenanceJob.updateMany({ where: { id: claim.jobId, status: "EXECUTING", preview: { path: ["lease"], equals: lease } }, data: { status: "SUCCEEDED", result } });
    if (!changed.count) throw new V5ApiError("CONFLICT", "执行记录已由另一轮恢复接管，请刷新结果", 409);
    await recordAdminAction({ adminId: raw.adminId, action: "TASK_REVERIFY_COMPLETED", targetType: "TASK", targetId: input.taskId, detail: { orderId: input.orderId, jobId: claim.jobId, reason: input.reason, verificationId: verification.id, version: verification.version } }, tx);
  });
  return result;
}
