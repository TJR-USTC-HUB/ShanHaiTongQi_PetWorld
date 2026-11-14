import { prisma as defaultPrisma } from "@/server/db";

type Db = typeof defaultPrisma;
export async function listIdentityHistory(userId: string, mode: "owner" | "sitter", db: Db = defaultPrisma) {
  if (mode === "owner") {
    return { mode, sessions: await db.agentSession.findMany({ where: { ownerId: userId }, orderBy: { updatedAt: "desc" }, take: 30, select: { id: true, phase: true, orderId: true, revision: true, createdAt: true, updatedAt: true } }) };
  }
  const provider = await db.providerProfile.findFirst({ where: { userId, status: "approved", isListed: true }, select: { id: true } });
  if (!provider) return { mode, orders: [] };
  return { mode, orders: await db.order.findMany({ where: { providerId: provider.id, status: "COMPLETED" }, orderBy: { updatedAt: "desc" }, take: 30, select: { id: true, status: true, source: true, serviceType: true, priceCents: true, updatedAt: true, pet: { select: { id: true, name: true, species: true } }, reportsV13: { orderBy: { version: "desc" }, take: 1, select: { id: true, status: true } } } }) };
}
