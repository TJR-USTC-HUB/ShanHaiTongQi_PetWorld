import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { applyState } from "@/server/admin/data-manager";
import { activeCards, setKnowledgeOverlay } from "@/server/ai/knowledge";
import { loadActiveCardsFromDb, syncSeedCards } from "@/server/knowledge/store";
import { listCandidateProviders } from "@/server/orders/state-machine";
import {
  approveProductContract,
  listOwnerOrders,
  listProviderTaskOffers,
  selectProductProvider,
} from "@/server/orders/product-system";
import { decideReviewApplication } from "@/server/admin/reviews";

const suffix = `p3-arch-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
let superAdminId = "";
let ownerId = "";
let sitterId = "";
let petId = "";
let providerId = "";
let orderId = "";
let completedOrderId = "";
let draftContractId = "";
let applicationId = "";
let vetCardId = "";
let seq = 0;

function key(tag: string) {
  seq += 1;
  return `${suffix}-${tag}-${seq}`.slice(0, 90);
}

describe("P3 cross-domain archive/disable runtime enforcement", () => {
  beforeAll(async () => {
    await syncSeedCards();
    const [admin, owner, sitter] = await Promise.all([
      prisma.adminAccount.create({ data: { username: `${suffix}-super`, passwordHash: "x", displayName: "Super", role: "SUPER", status: "ACTIVE" } }),
      prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } }),
      prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } }),
    ]);
    superAdminId = admin.id;
    ownerId = owner.id;
    sitterId = sitter.id;

    const pet = await prisma.pet.create({ data: { ownerId, slug: `${suffix}-pet`, name: "归档猫", species: "猫", profile: {}, publicPrefs: {} } });
    petId = pet.id;
    const provider = await prisma.providerProfile.create({
      data: {
        userId: sitterId, type: "individual", businessName: "归档测试宠托师",
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "50元", bio: suffix, status: "approved", isListed: true,
        latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000,
        tierPricing: [{ maxDistanceM: 5_000, priceCents: 5_000 }],
      },
    });
    providerId = provider.id;

    const order = await prisma.order.create({
      data: {
        ownerId, petId, source: "PLATFORM_MATCHED", status: "PLAN_REVIEW",
        district: "海淀区", serviceType: "PET_HOME_VISIT",
        pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } },
      },
    });
    orderId = order.id;

    const hash64 = "a".repeat(64);
    const draftContract = await prisma.careContractV13.create({
      data: {
        orderId, version: 1,
        content: { orderId, version: 1, schemaVersion: "1.3", tasks: [], contentHash: hash64 },
        requiredEvidence: [], verificationQuestions: [],
        contractHash: hash64, approvalStatus: "DRAFT",
      },
    });
    draftContractId = draftContract.id;

    const completed = await prisma.order.create({
      data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "COMPLETED", district: "海淀区" },
    });
    completedOrderId = completed.id;

    const app = await prisma.providerApplication.create({
      data: {
        applicantId: sitterId, profileId: providerId,
        serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"],
        priceText: "50元", bio: "测试归档申请", status: "pending", version: 1,
      },
    });
    applicationId = app.id;

    vetCardId = `A-test-${suffix.slice(-8).toLowerCase().replace(/[^a-z0-9]/g, "0")}`;
    await prisma.knowledgeCard.create({
      data: {
        id: vetCardId,
        library: "A",
        status: "REVIEWED",
        origin: "VET",
        version: 1,
        content: {
          id: vetCardId,
          library: "A",
          species: ["cat"],
          item: "测试归档危险食材",
          entities: ["测试归档危险食材"],
          level: "danger",
          reason: "用于测试后台归档后立即在运行时失效",
          sources: [{ tier: "REFERENCE", title: "测试参考资料", url: "https://example.org/test-card", accessed: "2026-12-09" }],
          reviewer: "测试兽医",
          reviewedAt: "2026-12-09",
          status: "reviewed",
          version: 1,
        },
      },
    });
  });

  it("hides archived knowledge-cards from runtime activeCards immediately and restores on restore", async () => {
    const before = await loadActiveCardsFromDb();
    setKnowledgeOverlay(before);
    expect(activeCards("A").some((c) => c.id === vetCardId)).toBe(true);

    const archived = await applyState(
      { id: superAdminId, role: "SUPER" },
      "knowledge-cards",
      vetCardId,
      "archive",
      { reason: "知识内容待复核先归档下线", idempotencyKey: key("kc-arch"), expectedRevision: 0 },
    );
    expect(archived.archivedAt).toBeTruthy();

    const afterArchive = await loadActiveCardsFromDb();
    setKnowledgeOverlay(afterArchive);
    expect(activeCards("A").some((c) => c.id === vetCardId)).toBe(false);

    await applyState(
      { id: superAdminId, role: "SUPER" },
      "knowledge-cards",
      vetCardId,
      "restore",
      { reason: "复核完成恢复生效", idempotencyKey: key("kc-rest"), expectedRevision: archived.revision },
    );
    const afterRestore = await loadActiveCardsFromDb();
    setKnowledgeOverlay(afterRestore);
    expect(activeCards("A").some((c) => c.id === vetCardId)).toBe(true);
    setKnowledgeOverlay(null);
  });

  it("excludes archived/disabled providers from candidate matching, selection, and offer inbox", async () => {
    const before = await listCandidateProviders(orderId, ownerId);
    expect(before.some((p) => p.providerId === providerId)).toBe(true);

    const archived = await applyState(
      { id: superAdminId, role: "SUPER" },
      "providers",
      providerId,
      "archive",
      { reason: "服务方暂停接单归档", idempotencyKey: key("prov-arch"), expectedRevision: 0 },
    );
    try {
      const after = await listCandidateProviders(orderId, ownerId);
      expect(after.some((p) => p.providerId === providerId)).toBe(false);
      await expect(selectProductProvider(orderId, ownerId, providerId)).rejects.toMatchObject({ code: "CONFLICT" });
      const inbox = await listProviderTaskOffers(sitterId);
      expect(inbox.recommended).toHaveLength(0);
      expect(inbox.accepted).toHaveLength(0);
    } finally {
      await applyState(
        { id: superAdminId, role: "SUPER" },
        "providers",
        providerId,
        "restore",
        { reason: "恢复服务方", idempotencyKey: key("prov-rest"), expectedRevision: archived.revision },
      );
    }
  });

  it("blocks approving an archived draft contract and blocks archiving an ACTIVE contract on an active order", async () => {
    const archived = await applyState(
      { id: superAdminId, role: "SUPER" },
      "contracts",
      draftContractId,
      "archive",
      { reason: "未生效协议草稿作废归档", idempotencyKey: key("con-arch"), expectedRevision: 0 },
    );
    try {
      await expect(
        approveProductContract(draftContractId, ownerId, prisma, {
          contractId: draftContractId,
          contractHash: "a".repeat(64),
          quoteCents: 5_000,
          acceptQuote: true,
          acceptCancellationTerms: true,
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
    } finally {
      await applyState(
        { id: superAdminId, role: "SUPER" },
        "contracts",
        draftContractId,
        "restore",
        { reason: "恢复草稿", idempotencyKey: key("con-rest"), expectedRevision: archived.revision },
      );
    }

    // Active contract on non-terminal order cannot be archived.
    await prisma.careContractV13.update({ where: { id: draftContractId }, data: { approvalStatus: "ACTIVE" } });
    try {
      await expect(
        applyState(
          { id: superAdminId, role: "SUPER" },
          "contracts",
          draftContractId,
          "archive",
          { reason: "尝试归档已生效协议", idempotencyKey: key("con-active"), expectedRevision: archived.revision + 1 },
        ),
      ).rejects.toMatchObject({ code: "CONTRACT_ACTIVE" });
    } finally {
      await prisma.careContractV13.update({ where: { id: draftContractId }, data: { approvalStatus: "DRAFT" } });
    }
  });

  it("excludes archived terminal orders from default owner order list and blocks archived provider applications from review decision", async () => {
    const listBefore = await listOwnerOrders({ ownerId, page: 1, pageSize: 20 });
    expect(listBefore.orders.some((o) => o.id === completedOrderId)).toBe(true);

    const archivedOrder = await applyState(
      { id: superAdminId, role: "SUPER" },
      "orders",
      completedOrderId,
      "archive",
      { reason: "归档历史已完成订单", idempotencyKey: key("ord-arch"), expectedRevision: 0 },
    );
    try {
      const listAfter = await listOwnerOrders({ ownerId, page: 1, pageSize: 20 });
      expect(listAfter.orders.some((o) => o.id === completedOrderId)).toBe(false);
    } finally {
      await applyState(
        { id: superAdminId, role: "SUPER" },
        "orders",
        completedOrderId,
        "restore",
        { reason: "恢复订单", idempotencyKey: key("ord-rest"), expectedRevision: archivedOrder.revision },
      );
    }

    const archivedApp = await applyState(
      { id: superAdminId, role: "SUPER" },
      "provider-applications",
      applicationId,
      "archive",
      { reason: "归档过期申请", idempotencyKey: key("app-arch"), expectedRevision: 0 },
    );
    try {
      await expect(
        decideReviewApplication({
          applicationId,
          adminId: superAdminId,
          action: "REJECT",
          version: 1,
          checklist: { profile: false, location: false, pricing: false, health: false, experience: false, history: false },
          reason: "已归档不应允许决定",
          idempotencyKey: key("app-decide"),
        }),
      ).rejects.toMatchObject({ status: 409 });
    } finally {
      await applyState(
        { id: superAdminId, role: "SUPER" },
        "provider-applications",
        applicationId,
        "restore",
        { reason: "恢复申请", idempotencyKey: key("app-rest"), expectedRevision: archivedApp.revision },
      );
    }
  });
});

afterAll(async () => {
  setKnowledgeOverlay(null);
  await prisma.managedRecordState.deleteMany({
    where: { recordId: { in: [vetCardId, providerId, draftContractId, completedOrderId, applicationId].filter(Boolean) } },
  }).catch(() => undefined);
  if (vetCardId) await prisma.knowledgeCard.delete({ where: { id: vetCardId } }).catch(() => undefined);
  for (const id of [orderId, completedOrderId]) if (id) await prisma.order.delete({ where: { id } }).catch(() => undefined);
  if (applicationId) await prisma.providerApplication.delete({ where: { id: applicationId } }).catch(() => undefined);
  if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
  if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
  for (const id of [ownerId, sitterId]) if (id) await prisma.user.delete({ where: { id } }).catch(() => undefined);
  if (superAdminId) {
    await prisma.dataMaintenanceJob.deleteMany({ where: { createdByAdminId: superAdminId } }).catch(() => undefined);
    await prisma.adminActionLog.deleteMany({ where: { adminId: superAdminId } }).catch(() => undefined);
    await prisma.adminAccount.delete({ where: { id: superAdminId } }).catch(() => undefined);
  }
});
