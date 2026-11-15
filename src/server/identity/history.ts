import { prisma as defaultPrisma } from "@/server/db";
import { summarizeSession, taskWordsFromContract } from "./session-title";

type Db = typeof defaultPrisma;
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

export async function listIdentityHistory(userId: string, mode: "owner" | "sitter", db: Db = defaultPrisma) {
  if (mode === "owner") {
    const rows = await db.agentSession.findMany({
      where: { ownerId: userId }, orderBy: { updatedAt: "desc" }, take: 40,
      select: {
        id: true, phase: true, orderId: true, revision: true, createdAt: true, updatedAt: true, petDrafts: true, requestDraft: true, context: true,
        _count: { select: { messages: true } },
        messages: { where: { role: "user" }, orderBy: { createdAt: "asc" }, take: 1, select: { text: true } },
        order: { select: { status: true, priceCents: true, pet: { select: { name: true } }, contracts: { orderBy: { version: "desc" }, take: 1, select: { content: true } } } },
      },
    });
    const sessions = rows
      .slice(0, 30)
      .map((row) => {
        const known = record(record(row.requestDraft).known);
        const contextPets = Array.isArray(record(row.context).pets) ? record(row.context).pets as Array<Record<string, unknown>> : [];
        const knownPet = typeof known.petId === "string" ? contextPets.find((pet) => pet.petId === known.petId) : undefined;
        const draftNames = (Array.isArray(row.petDrafts) ? row.petDrafts as Array<Record<string, unknown>> : []).map((draft) => String(record(draft.fields).name ?? ""));
        const title = summarizeSession({
          petName: row.order?.pet.name ?? (typeof knownPet?.name === "string" ? knownPet.name : undefined),
          taskWords: taskWordsFromContract(row.order?.contracts[0]?.content),
          petSpecies: (Array.isArray(row.petDrafts) ? row.petDrafts as Array<Record<string, unknown>> : []).map((draft) => String(record(draft.fields).species ?? "")).find(Boolean),
          hasOrder: Boolean(row.orderId), hasRequest: Boolean(known.serviceType), petDraftNames: draftNames, firstUserMessage: row.messages[0]?.text,
        });
        return {
          id: row.id, phase: row.phase, orderId: row.orderId, revision: row.revision, createdAt: row.createdAt, updatedAt: row.updatedAt,
          title, archived: row.phase === "ARCHIVED",
          // 刚打开、什么都没说也没有订单的空会话：接口照常返回，手机端历史抽屉不显示
          empty: !row.orderId && row._count.messages === 0 && !(Array.isArray(row.petDrafts) && row.petDrafts.length > 0), orderStatus: row.order?.status ?? null, priceCents: row.order?.priceCents ?? null,
        };
      });
    return { mode, sessions };
  }
  const provider = await db.providerProfile.findFirst({ where: { userId, status: "approved", isListed: true }, select: { id: true } });
  if (!provider) return { mode, orders: [] };
  const orders = await db.order.findMany({
    where: { providerId: provider.id, status: "COMPLETED" }, orderBy: { updatedAt: "desc" }, take: 30,
    select: { id: true, status: true, source: true, serviceType: true, priceCents: true, updatedAt: true, pet: { select: { id: true, name: true, species: true } }, reportsV13: { orderBy: { version: "desc" }, take: 1, select: { id: true, status: true } }, contracts: { orderBy: { version: "desc" }, take: 1, select: { content: true } } },
  });
  return { mode, orders: orders.map(({ contracts, ...order }) => ({ ...order, title: summarizeSession({ petName: order.pet.name, taskWords: taskWordsFromContract(contracts[0]?.content), hasOrder: true }) })) };
}
