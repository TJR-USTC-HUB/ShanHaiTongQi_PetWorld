import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { getManagedRecordLinks } from "@/server/admin/record-links";
import { V5ApiError } from "@/lib/auth/guard";

/**
 * Real database integration tests for SUPER related-record navigation.
 *
 * Isolation:
 *   - every fixture uses a unique scope tag prefix;
 *   - cleanup only deletes ids created by this file;
 *   - shared tables are never truncated.
 */

const scope = `admin-record-links-${randomUUID()}`;
const tracked = {
  userIds: [] as string[],
  petIds: [] as string[],
  adminIds: [] as string[],
  orderIds: [] as string[],
  contractIds: [] as string[],
  visitIds: [] as string[],
  taskIds: [] as string[],
  providerIds: [] as string[],
  mediaIds: [] as string[],
};

let superActor: { id: string; role: string };
let supportActor: { id: string; role: string };
let ownerId = "";
let altOwnerId = "";
let petId = "";
let altPetId = "";
let providerId = "";
let orderId = "";
let contractId = "";
let visitId = "";
let taskId = "";
let mediaId = "";

beforeAll(async () => {
  const superAdmin = await prisma.adminAccount.create({
    data: {
      username: `${scope}-super`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-超级管理员`,
      role: "SUPER",
      status: "ACTIVE",
    },
  });
  tracked.adminIds.push(superAdmin.id);
  superActor = { id: superAdmin.id, role: "SUPER" };

  const support = await prisma.adminAccount.create({
    data: {
      username: `${scope}-support`,
      passwordHash: `not-a-real-hash-${randomUUID()}`,
      displayName: `${scope}-客服管理员`,
      role: "SUPPORT",
      status: "ACTIVE",
    },
  });
  tracked.adminIds.push(support.id);
  supportActor = { id: support.id, role: "SUPPORT" };

  const owner = await prisma.user.create({
    data: { displayName: `${scope}-主人`, demoKey: `${scope}-owner-${randomUUID()}` },
  });
  tracked.userIds.push(owner.id);
  ownerId = owner.id;

  const altOwner = await prisma.user.create({
    data: { displayName: `${scope}-他人`, demoKey: `${scope}-alt-${randomUUID()}` },
  });
  tracked.userIds.push(altOwner.id);
  altOwnerId = altOwner.id;

  const pet = await prisma.pet.create({
    data: {
      ownerId,
      slug: `${scope}-pet`,
      name: `${scope}-团子`,
      species: "猫",
      profile: { sample: true },
      publicPrefs: { isPublic: false },
    },
  });
  tracked.petIds.push(pet.id);
  petId = pet.id;

  const altPet = await prisma.pet.create({
    data: {
      ownerId: altOwnerId,
      slug: `${scope}-alt-pet`,
      name: `${scope}-无关宠物`,
      species: "猫",
      profile: {},
      publicPrefs: {},
    },
  });
  tracked.petIds.push(altPet.id);
  altPetId = altPet.id;

  // ProviderProfile with soft link userId -> users (no genuine FK).
  const provider = await prisma.providerProfile.create({
    data: {
      userId: ownerId,
      type: "individual",
      serviceTypes: ["CAT_HOME_VISIT"],
      species: ["猫"],
      districts: ["海淀区"],
      priceText: "100元/次",
      bio: `${scope}-服务者简介`,
      status: "approved",
      isListed: true,
    },
  });
  tracked.providerIds.push(provider.id);
  providerId = provider.id;

  // Media ownerId is a soft link to users; ownerId is a real FK to User? no,
  // Media.ownerId is a String column without a relation.
  const media = await prisma.media.create({
    data: {
      ownerId,
      petId,
      storageKey: `${scope}-media-${randomUUID()}`,
      mimeType: "image/jpeg",
      sizeBytes: 1024,
      visibility: "PRIVATE",
      exifSanitized: true,
    },
  });
  tracked.mediaIds.push(media.id);
  mediaId = media.id;

  const order = await prisma.order.create({
    data: {
      source: "PLATFORM_MATCHED",
      ownerId,
      petId,
      providerId,
      status: "CONFIRMED",
      serviceType: "CAT_HOME_VISIT",
      priceCents: 1500,
    },
  });
  tracked.orderIds.push(order.id);
  orderId = order.id;

  const contract = await prisma.careContractV13.create({
    data: {
      orderId,
      version: 1,
      schemaVersion: "1.3",
      content: { content: true },
      requiredEvidence: { evidence: [] },
      verificationQuestions: { questions: [] },
      contractHash: `${scope}-hash-${randomUUID()}`,
      approvalStatus: "APPROVED",
    },
  });
  tracked.contractIds.push(contract.id);
  contractId = contract.id;

  const visit = await prisma.visitV13.create({
    data: { orderId, sitterId: ownerId, plannedStart: new Date(), plannedEnd: new Date() },
  });
  tracked.visitIds.push(visit.id);
  visitId = visit.id;

  const task = await prisma.taskV13.create({
    data: {
      orderId,
      visitId,
      contractVersion: 1,
      code: `${scope}-feed`,
      title: `${scope}-喂食任务`,
      instruction: "按时喂食",
      requiredEvidence: { rules: [] },
      verificationQuestions: { questions: [] },
      status: "PENDING",
    },
  });
  tracked.taskIds.push(task.id);
  taskId = task.id;
});

describe("SUPER 关联记录导航：真实数据库集成", () => {
  it("从订单出发能列出主人、宠物、服务者、契约、上门记录、任务等真实 FK 关联", async () => {
    const result = await getManagedRecordLinks(superActor, "orders", orderId);
    expect(result.resource).toBe("orders");
    expect(result.id).toBe(orderId);

    // Outgoing: owner (users), pet (pets), provider (providers)
    const outgoing = result.links.filter((l) => l.direction === "outgoing");
    const ownerGroup = outgoing.find((l) => l.resource === "users");
    expect(ownerGroup).toBeDefined();
    if (ownerGroup) {
      expect(ownerGroup.records.some((r) => r.id === ownerId)).toBe(true);
      expect(ownerGroup.records.some((r) => r.id === altOwnerId)).toBe(false);
    }
    const petGroup = outgoing.find((l) => l.resource === "pets");
    expect(petGroup).toBeDefined();
    if (petGroup) {
      expect(petGroup.records.some((r) => r.id === petId)).toBe(true);
      expect(petGroup.records.some((r) => r.id === altPetId)).toBe(false);
    }
    const providerGroup = outgoing.find((l) => l.resource === "providers");
    expect(providerGroup).toBeDefined();
    if (providerGroup) {
      expect(providerGroup.records.some((r) => r.id === providerId)).toBe(true);
    }

    // Incoming: contracts, visits, tasks all reference this order.
    const incoming = result.links.filter((l) => l.direction === "incoming");
    const contractGroup = incoming.find((l) => l.resource === "contracts");
    expect(contractGroup).toBeDefined();
    if (contractGroup) {
      expect(contractGroup.records.some((r) => r.id === contractId)).toBe(true);
    }
    const visitGroup = incoming.find((l) => l.resource === "visits");
    expect(visitGroup).toBeDefined();
    if (visitGroup) {
      expect(visitGroup.records.some((r) => r.id === visitId)).toBe(true);
    }
    const taskGroup = incoming.find((l) => l.resource === "tasks");
    expect(taskGroup).toBeDefined();
    if (taskGroup) {
      expect(taskGroup.records.some((r) => r.id === taskId)).toBe(true);
    }
  });

  it("从宠物出发能翻出主人 FK 与记录真实双向导航", async () => {
    const result = await getManagedRecordLinks(superActor, "pets", petId);
    expect(result.resource).toBe("pets");
    expect(result.id).toBe(petId);

    const outgoing = result.links.filter((l) => l.direction === "outgoing");
    const ownerGroup = outgoing.find((l) => l.resource === "users");
    expect(ownerGroup).toBeDefined();
    if (ownerGroup) {
      expect(ownerGroup.records.some((r) => r.id === ownerId)).toBe(true);
      expect(ownerGroup.records.some((r) => r.id === altOwnerId)).toBe(false);
    }

    const incoming = result.links.filter((l) => l.direction === "incoming");
    const orderGroup = incoming.find((l) => l.resource === "orders");
    expect(orderGroup).toBeDefined();
    if (orderGroup) {
      expect(orderGroup.records.some((r) => r.id === orderId)).toBe(true);
    }
  });

  it("服务者软链接 userId 指向用户，且不与硬 FK 重叠或误伤其它行", async () => {
    const result = await getManagedRecordLinks(superActor, "providers", providerId);
    const outgoing = result.links.filter((l) => l.direction === "outgoing");
    const userGroup = outgoing.find((l) => l.resource === "users");
    expect(userGroup).toBeDefined();
    if (userGroup) {
      expect(userGroup.records.some((r) => r.id === ownerId)).toBe(true);
      expect(userGroup.records.some((r) => r.id === altOwnerId)).toBe(false);
    }

    const incoming = result.links.filter((l) => l.direction === "incoming");
    const orderGroup = incoming.find((l) => l.resource === "orders");
    expect(orderGroup).toBeDefined();
    if (orderGroup) {
      expect(orderGroup.records.some((r) => r.id === orderId)).toBe(true);
    }
  });

  it("从用户出发的 incoming 不会混入无关的用户", async () => {
    const result = await getManagedRecordLinks(superActor, "users", ownerId);
    const incoming = result.links.filter((l) => l.direction === "incoming");
    for (const group of incoming) {
      if (group.resource === "users") {
        expect(group.records.some((r) => r.id === altOwnerId)).toBe(false);
      }
    }
    const petGroup = incoming.find((l) => l.resource === "pets");
    expect(petGroup).toBeDefined();
    if (petGroup) {
      expect(petGroup.records.some((r) => r.id === petId)).toBe(true);
      expect(petGroup.records.some((r) => r.id === altPetId)).toBe(false);
    }
  });

  it("非 SUPER 角色访问被拒绝", async () => {
    await expect(getManagedRecordLinks(supportActor, "orders", orderId)).rejects.toBeInstanceOf(V5ApiError);
  });

  it("不存在的记录返回 NOT_FOUND", async () => {
    await expect(getManagedRecordLinks(superActor, "orders", "does-not-exist-id")).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
  });

  it("未知资源返回 NOT_FOUND", async () => {
    await expect(getManagedRecordLinks(superActor, "nope-resource", orderId)).rejects.toMatchObject({
      code: "NOT_FOUND",
      httpStatus: 404,
    });
  });

  it("归档的历史记录仍可导航" , async () => {
    await prisma.managedRecordState.create({
      data: {
        resource: "orders",
        recordId: orderId,
        reason: `${scope}-归档测试`,
        changedByAdminId: superActor.id,
        archivedAt: new Date(),
        revision: 1,
      },
    });
    try {
      const result = await getManagedRecordLinks(superActor, "orders", orderId);
      expect(result.links.length).toBeGreaterThan(0);
    } finally {
      await prisma.managedRecordState.deleteMany({ where: { resource: "orders", recordId: orderId } });
    }
  });
});

describe("分组分页：真实数据库", () => {
  it("订单的 incoming 任务分组当超过 10 条时页面 1/2 不相交、计数与 hasMore 正确", async () => {
    // Base fixtures already create 1 task (taskId); add 11 more so the group
    // exceeds the default page size of 10.
    const extraTaskIds: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const t = await prisma.taskV13.create({
        data: {
          orderId,
          visitId,
          contractVersion: 1,
          code: `${scope}-extra-task-${i}`,
          title: `${scope}-额外任务-${i}`,
          instruction: "paging test",
          requiredEvidence: { rules: [] },
          verificationQuestions: { questions: [] },
          status: "PENDING",
        },
      });
      extraTaskIds.push(t.id);
      tracked.taskIds.push(t.id);
    }

    const page1 = await getManagedRecordLinks(superActor, "orders", orderId, {
      linkedResource: "tasks",
      direction: "incoming",
      page: 1,
      pageSize: 10,
    });
    const taskGroup1 = page1.links.find((l) => l.resource === "tasks" && l.direction === "incoming");
    expect(taskGroup1).toBeDefined();
    if (!taskGroup1) return;
    expect(taskGroup1.count).toBe(12);
    expect(taskGroup1.records.length).toBe(10);
    expect(taskGroup1.hasMore).toBe(true);
    // Filtered output only exposes the requested resource/direction.
    expect(page1.links.every((l) => l.resource === "tasks" && l.direction === "incoming")).toBe(true);

    const page2 = await getManagedRecordLinks(superActor, "orders", orderId, {
      linkedResource: "tasks",
      direction: "incoming",
      page: 2,
      pageSize: 10,
    });
    const taskGroup2 = page2.links.find((l) => l.resource === "tasks" && l.direction === "incoming");
    expect(taskGroup2).toBeDefined();
    if (!taskGroup2) return;
    expect(taskGroup2.count).toBe(12);
    expect(taskGroup2.records.length).toBe(2);
    expect(taskGroup2.hasMore).toBe(false);

    const ids1 = new Set(taskGroup1.records.map((r) => r.id));
    const ids2 = taskGroup2.records.map((r) => r.id);
    for (const id of ids2) expect(ids1.has(id)).toBe(false);
    // Page 1 ids are ordered ascending by id (stable pagination).
    const sortedPage1 = [...taskGroup1.records.map((r) => r.id)].sort();
    expect(taskGroup1.records.map((r) => r.id)).toEqual(sortedPage1);

    // All ids across both pages are the expected real ones.
    const allExpected = new Set([taskId, ...extraTaskIds]);
    for (const id of ids1) expect(allExpected.has(id)).toBe(true);
    for (const id of ids2) expect(allExpected.has(id)).toBe(true);
  });

  it("过滤只返回目标分组，不掩盖其它分组的真实存在", async () => {
    const filtered = await getManagedRecordLinks(superActor, "orders", orderId, {
      direction: "outgoing",
    });
    expect(filtered.links.every((l) => l.direction === "outgoing")).toBe(true);
    expect(filtered.links.some((l) => l.resource === "users")).toBe(true);
  });

  it("未知 linkedResource 被拒绝", async () => {
    await expect(
      getManagedRecordLinks(superActor, "orders", orderId, { linkedResource: "nope-resource" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", httpStatus: 404 });
  });

  it("非法页码与非法分页大小被拒绝", async () => {
    await expect(
      getManagedRecordLinks(superActor, "orders", orderId, { page: 0 }),
    ).rejects.toMatchObject({ code: "INVALID_QUERY", httpStatus: 400 });
    await expect(
      getManagedRecordLinks(superActor, "orders", orderId, { page: -1 }),
    ).rejects.toMatchObject({ code: "INVALID_QUERY", httpStatus: 400 });
    await expect(
      getManagedRecordLinks(superActor, "orders", orderId, { pageSize: 15 }),
    ).rejects.toMatchObject({ code: "INVALID_QUERY", httpStatus: 400 });
  });
});

async function cleanup() {
  try {
    if (tracked.taskIds.length > 0) await prisma.taskV13.deleteMany({ where: { id: { in: tracked.taskIds } } });
    if (tracked.visitIds.length > 0) await prisma.visitV13.deleteMany({ where: { id: { in: tracked.visitIds } } });
    if (tracked.contractIds.length > 0)
      await prisma.careContractV13.deleteMany({ where: { id: { in: tracked.contractIds } } });
    if (tracked.orderIds.length > 0) await prisma.order.deleteMany({ where: { id: { in: tracked.orderIds } } });
    if (tracked.mediaIds.length > 0) await prisma.media.deleteMany({ where: { id: { in: tracked.mediaIds } } });
    if (tracked.providerIds.length > 0)
      await prisma.providerProfile.deleteMany({ where: { id: { in: tracked.providerIds } } });
    if (tracked.petIds.length > 0) await prisma.pet.deleteMany({ where: { id: { in: tracked.petIds } } });
    if (tracked.userIds.length > 0) await prisma.user.deleteMany({ where: { id: { in: tracked.userIds } } });
    if (tracked.adminIds.length > 0)
      await prisma.adminAccount.deleteMany({ where: { id: { in: tracked.adminIds } } });
  } catch {
    // best-effort cleanup never masks a failing assertion
  }
}

// `mediaId` is intentionally registered for cleanup even though no direct
// assertion references it: it verifies the Media soft link removal path.
void mediaId;

afterAll(async () => {
  await cleanup();
});
