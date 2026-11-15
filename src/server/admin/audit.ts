import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db";

type Db = PrismaClient | Prisma.TransactionClient;

/** Administrator actions are append only. Never put passwords or private files in detail. */
export async function recordAdminAction(input: {
  adminId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  detail?: Prisma.InputJsonValue;
  ip?: string | null;
}, db: Db = prisma) {
  return db.adminActionLog.create({
    data: {
      adminId: input.adminId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      detail: input.detail ?? {},
      ip: input.ip ?? null,
    },
  });
}
