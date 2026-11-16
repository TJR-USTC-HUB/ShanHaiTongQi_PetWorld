import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { readOrderAgentMemory, updateOrderAgentMemory } from "@/server/agent/workflow-memory";

let ownerId = "";
let petId = "";
let orderId = "";

beforeAll(async () => {
  const owner = await prisma.user.create({ data: { phone: `187${Date.now().toString().slice(-8)}`, displayName: "并发工作记忆测试" } });
  ownerId = owner.id;
  const pet = await prisma.pet.create({ data: { ownerId, slug: `agent-memory-${Date.now()}`, name: "并发测试猫", species: "猫", profile: {}, publicPrefs: {} } });
  petId = pet.id;
  const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, petId, requestRaw: "并发工作记忆", status: "DRAFT" } });
  orderId = order.id;
});

afterAll(async () => {
  if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
});

describe("order agent memory concurrency", () => {
  it("serializes concurrent section updates and preserves both writes", async () => {
    const [intake, plan] = await Promise.all([
      updateOrderAgentMemory({ orderId, stage: "intake-planning", section: "intake", data: { source: "intake" } }),
      updateOrderAgentMemory({ orderId, stage: "intake-planning", section: "plan", data: { source: "plan" } }),
    ]);
    expect(new Set([intake.version, plan.version])).toEqual(new Set([2, 3]));
    const memory = await readOrderAgentMemory(orderId);
    expect(memory.version).toBe(3);
    expect(memory.intake.data).toMatchObject({ source: "intake" });
    expect(memory.plan.data).toMatchObject({ source: "plan" });
  });
});
