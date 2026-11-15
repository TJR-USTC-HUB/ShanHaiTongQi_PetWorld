import { afterEach, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { addressReference, createServiceAddress, deleteServiceAddress, listServiceAddresses, updateServiceAddress } from "@/server/addresses";
import { PrismaConversationDomainServices } from "@/server/conversation/prisma";
import { createPlatformOrderFromConversation, getProductOrder, selectProductOrderAddress } from "@/server/orders/product-system";

const users: string[] = [];
const profiles: string[] = [];
const createUser = async (name: string) => {
  const user = await prisma.user.create({ data: { displayName: name } });
  users.push(user.id);
  return user;
};
afterEach(async () => {
  for (const id of profiles.splice(0)) await prisma.providerProfile.delete({ where: { id } }).catch(() => undefined);
  for (const id of users.splice(0)) await prisma.user.delete({ where: { id } }).catch(() => undefined);
});

describe("owner service address book", () => {
  it("keeps saved addresses owner-scoped and maintains one reusable default", async () => {
    const owner = await createUser("地址簿主人");
    const stranger = await createUser("其他用户");
    const home = await createServiceAddress(owner.id, { label: "家", district: "海淀区", detail: "中关村路 1 号 2 单元 301" });
    const office = await createServiceAddress(owner.id, { label: "公司", district: "朝阳区", detail: "望京路 8 号 A 座 401", isDefault: true });
    expect((await listServiceAddresses(owner.id)).map((item) => [item.id, item.isDefault])).toEqual([[office.id, true], [home.id, false]]);
    expect(await listServiceAddresses(stranger.id)).toEqual([]);
    await expect(updateServiceAddress(stranger.id, home.id, { detail: "恶意覆盖 9 号楼" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await updateServiceAddress(owner.id, home.id, { isDefault: true });
    expect((await listServiceAddresses(owner.id)).filter((item) => item.isDefault).map((item) => item.id)).toEqual([home.id]);
    await deleteServiceAddress(owner.id, home.id);
    expect((await listServiceAddresses(owner.id)).find((item) => item.isDefault)?.id).toBe(office.id);
  });

  it("copies a private order snapshot and hides it from the provider until acceptance", async () => {
    const owner = await createUser("地址快照主人");
    const sitter = await createUser("地址快照服务方");
    const pet = await prisma.pet.create({ data: { ownerId: owner.id, slug: `address-pet-${owner.id}`, name: "奶糖", species: "猫", profile: {}, publicPrefs: {} } });
    const address = await createServiceAddress(owner.id, { label: "家", district: "海淀区", detail: "海淀路 12 号 3 单元 502" });
    const domain = new PrismaConversationDomainServices();
    const initial = await domain.createConversation(owner.id);
    const known = { serviceType: "CAT_HOME_VISIT" as const, petId: pet.id, preferredStart: "2030-01-02T10:00:00+08:00", budgetCents: 6000 };
    await domain.saveConversation({ ...initial, revision: 1, context: { ...initial.context, known }, requestDraft: {
      draftId: "address-request", known, missingRequired: ["serviceAddressRef", "district"], ownerQuestions: [], sourceSpans: [],
    } }, owner.id, 0, "address-request-draft");
    const incomplete = await createPlatformOrderFromConversation(initial.conversationId, owner.id);
    expect(incomplete.order.status).toBe("NEEDS_INFO");
    await expect(domain.setServiceLocation({ conversationId: initial.conversationId, actorId: sitter.id,
      serviceAddressRef: addressReference(address.id), district: "海淀区" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const selected = await domain.setServiceLocation({ conversationId: initial.conversationId, actorId: owner.id,
      serviceAddressRef: addressReference(address.id), district: "海淀区" });
    expect(JSON.stringify(selected)).not.toContain(address.detail);
    const { order } = await createPlatformOrderFromConversation(initial.conversationId, owner.id);
    expect(order.id).toBe(incomplete.order.id);
    expect(order.status).toBe("PLAN_REVIEW");
    expect(order.addressRef).toBe(addressReference(address.id));
    expect(order.serviceAddressSnapshot).toMatchObject({ detail: address.detail, district: "海淀区" });
    await updateServiceAddress(owner.id, address.id, { detail: "新地址 99 号楼 801" });
    const ownerView = await getProductOrder(order.id, owner.id);
    expect(ownerView.serviceAddress?.detail).toBe(address.detail);
    expect(ownerView.serviceAddressSnapshot).toBeNull();
    expect(JSON.stringify(ownerView.requestParsed)).not.toContain(address.detail);
    await selectProductOrderAddress(order.id, owner.id, address.id);
    expect((await getProductOrder(order.id, owner.id)).serviceAddress?.detail).toBe("新地址 99 号楼 801");
    expect((await prisma.careContractV13.count({ where: { orderId: order.id } }))).toBe(1);
    const provider = await prisma.providerProfile.create({ data: { userId: sitter.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: "示例", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true } });
    profiles.push(provider.id);
    await prisma.order.update({ where: { id: order.id }, data: { providerId: provider.id, sitterId: sitter.id, status: "PROVIDER_PENDING" } });
    const before = await getProductOrder(order.id, sitter.id);
    expect(before.serviceAddress).toBeNull();
    expect(before.serviceAddressSnapshot).toBeNull();
    expect(before.addressRef).toBeNull();
    await prisma.order.update({ where: { id: order.id }, data: { status: "CONFIRMED" } });
    const after = await getProductOrder(order.id, sitter.id);
    expect(after.serviceAddress?.detail).toBe("新地址 99 号楼 801");
    expect(await prisma.auditLog.count({ where: { actorId: sitter.id, action: "read_order_address", resourceId: order.id } })).toBe(1);
    await expect(selectProductOrderAddress(order.id, owner.id, address.id)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
