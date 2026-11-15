import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/server/db";
import { acceptComplaint, addAdminComplaintMessage, addPartyMessage, confirmComplaint, createComplaint, listAdminComplaints, readAdminComplaint, readAdminComplaintForDisplay, readPartyComplaint, reopenComplaint, requestComplaintInfo, resolveComplaint, withdrawComplaint } from "@/server/complaints";

const ids = { owner: "", sitter: "", outsider: "", pet: "", provider: "", order: "" };
const admin = { id: `admin-complaint-${crypto.randomUUID()}` };
const key = () => crypto.randomUUID();
const input = (override: Record<string, unknown> = {}) => ({ orderId: ids.order, category: "EVIDENCE_MISMATCH" as const, description: "换水后的照片与实际不符，请核对。", mediaIds: [], requestedResolution: "请说明", idempotencyKey: key(), ...override });

beforeAll(async () => {
  const owner = await prisma.user.create({ data: { displayName: "投诉测试主人" } });
  const sitter = await prisma.user.create({ data: { displayName: "投诉测试宠托师" } });
  const outsider = await prisma.user.create({ data: { displayName: "投诉测试旁观者" } });
  ids.owner = owner.id; ids.sitter = sitter.id; ids.outsider = outsider.id;
  const pet = await prisma.pet.create({ data: { ownerId: owner.id, slug: `complaint-${key()}`, name: "奶糖", species: "猫", profile: {}, publicPrefs: {} } });
  ids.pet = pet.id;
  const provider = await prisma.providerProfile.create({ data: { userId: sitter.id, type: "individual", serviceTypes: ["CAT_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "测试报价", bio: "测试", status: "approved", linkedPublicPetIds: [], isListed: true, demoFlag: true } });
  ids.provider = provider.id;
  const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId: owner.id, sitterId: sitter.id, providerId: provider.id, petId: pet.id, status: "IN_PROGRESS", priceCents: 6000 } });
  ids.order = order.id;
});
afterAll(async () => {
  if (ids.order) await prisma.order.deleteMany({ where: { id: ids.order } });
  if (ids.provider) await prisma.providerProfile.deleteMany({ where: { id: ids.provider } });
  if (ids.pet) await prisma.pet.deleteMany({ where: { id: ids.pet } });
  for (const id of [ids.owner, ids.sitter, ids.outsider]) if (id) await prisma.user.deleteMany({ where: { id } });
});

describe("售后投诉的持久化状态、权限与幂等", () => {
  it("提交、受理、请对方说明、回复、结论、确认结案；重试不重复写", async () => {
    const creation = input({ category: "PET_ABNORMAL", description: "宠物出现异常，需人工核对。" });
    const complaint = await createComplaint({ id: ids.owner }, creation);
    expect(complaint.priority).toBe("HIGH");
    expect(complaint.status).toBe("SUBMITTED");
    expect((await createComplaint({ id: ids.owner }, creation)).id).toBe(complaint.id);
    await expect(createComplaint({ id: ids.owner }, input())).rejects.toMatchObject({ code: "CONFLICT" });
    const acceptKey = key();
    expect((await acceptComplaint(complaint.id, admin, acceptKey)).status).toBe("IN_PROGRESS");
    expect((await acceptComplaint(complaint.id, admin, acceptKey)).status).toBe("IN_PROGRESS");
    const requested = await requestComplaintInfo(complaint.id, admin, { target: "RESPONDENT", message: "请说明现场情况。", idempotencyKey: key() });
    expect(requested.status).toBe("WAITING_RESPONDENT");
    await expect(resolveComplaint(complaint.id, admin, { verdict: "PARTLY_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "已核对资料。", idempotencyKey: key() })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await addPartyMessage(complaint.id, { id: ids.sitter }, { body: "现场记录已补充。", mediaIds: [], idempotencyKey: key() })).status).toBe("IN_PROGRESS");
    await addAdminComplaintMessage(complaint.id, admin, { body: "仅管理员查看的核对备注。", internal: true, idempotencyKey: key() });
    const resolution = await resolveComplaint(complaint.id, admin, { verdict: "PARTLY_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "已核对双方材料，保留原始记录。", idempotencyKey: key() });
    expect(resolution.status).toBe("ANSWERED");
    expect(resolution.refundState).toBe("NONE");
    const ownerView = await readPartyComplaint(complaint.id, { id: ids.owner });
    expect(JSON.stringify(ownerView)).not.toContain("仅管理员查看的核对备注");
    expect(ownerView.messages.some((message) => message.body.includes("已核对双方材料"))).toBe(true);
    const adminView = await readAdminComplaint(complaint.id);
    expect(adminView.messages.some((message) => message.internal && message.body.includes("核对备注"))).toBe(true);
    expect(adminView.orderMaterials.order.id).toBe(ids.order);
    expect((await confirmComplaint(complaint.id, { id: ids.owner }, key())).status).toBe("CLOSED");
    expect(await prisma.orderEventV13.count({ where: { orderId: ids.order, eventType: "COMPLAINT_ACCEPTED", payload: { path: ["complaintId"], equals: complaint.id } } })).toBe(1);
    expect(await prisma.adminActionLog.count({ where: { adminId: admin.id, targetId: complaint.id, action: "COMPLAINT_ACCEPT" } })).toBe(1);
  });

  it("拒绝越权访问、错误状态转移与复用幂等键修改内容", async () => {
    const complaint = await createComplaint({ id: ids.owner }, input());
    await expect(readPartyComplaint(complaint.id, { id: ids.outsider })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(confirmComplaint(complaint.id, { id: ids.sitter }, key())).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(resolveComplaint(complaint.id, admin, { verdict: "UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "不应提前答复", idempotencyKey: key() })).rejects.toMatchObject({ code: "CONFLICT" });
    const acceptKey = key();
    await acceptComplaint(complaint.id, admin, acceptKey);
    await expect(requestComplaintInfo(complaint.id, admin, { target: "RESPONDENT", message: "复用操作键", idempotencyKey: acceptKey })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resolveComplaint(complaint.id, admin, { verdict: "UPHELD", resolutionType: "REFUND_FULL", refundCents: 6000, reply: "要求退款", idempotencyKey: key() })).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await withdrawComplaint(complaint.id, { id: ids.owner }, key())).status).toBe("WITHDRAWN");
    await expect(addPartyMessage(complaint.id, { id: ids.sitter }, { body: "已撤回后不能说话", mediaIds: [], idempotencyKey: key() })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("已答复只能重新处理一次，内部备注仅管理员可见，高风险置顶", async () => {
    const first = await createComplaint({ id: ids.owner }, input());
    await acceptComplaint(first.id, admin, key());
    await resolveComplaint(first.id, admin, { verdict: "NOT_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "经核对，目前材料不足以支持投诉。", idempotencyKey: key() });
    expect((await reopenComplaint(first.id, { id: ids.owner }, key())).status).toBe("IN_PROGRESS");
    await resolveComplaint(first.id, admin, { verdict: "PARTLY_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "复核后补充说明。", idempotencyKey: key() });
    await expect(reopenComplaint(first.id, { id: ids.owner }, key())).rejects.toMatchObject({ code: "CONFLICT" });
    await confirmComplaint(first.id, { id: ids.owner }, key());
    const next = await createComplaint({ id: ids.owner }, input({ category: "PET_ABNORMAL" }));
    const list = await listAdminComplaints({ page: 1 });
    expect(list.complaints.findIndex((item) => item.id === next.id)).toBeLessThan(list.complaints.findIndex((item) => item.id === first.id));
    await withdrawComplaint(next.id, { id: ids.owner }, key());
  });

  it("后台默认遮挡私密文字，显式查看原文才写审计", async () => {
    const description = "请核对中关村路 18号的现场情况，电话 13800138000。";
    const complaint = await createComplaint({ id: ids.owner }, input({ description }));
    try {
      const masked = await readAdminComplaintForDisplay(complaint.id, admin);
      expect(masked.description).not.toContain("13800138000");
      expect(masked.description).not.toContain("中关村路 18号");
      expect(await prisma.adminActionLog.count({ where: { action: "COMPLAINT_SENSITIVE_VIEW", targetId: complaint.id } })).toBe(0);
      expect((await readAdminComplaintForDisplay(complaint.id, admin, true)).description).toBe(description);
      expect(await prisma.adminActionLog.count({ where: { action: "COMPLAINT_SENSITIVE_VIEW", targetId: complaint.id } })).toBe(1);
    } finally { await withdrawComplaint(complaint.id, { id: ids.owner }, key()); }
  });

  it("成立且重做只给服务方记一次成立投诉，72 小时后自动结案", async () => {
    const complaint = await createComplaint({ id: ids.owner }, input());
    await acceptComplaint(complaint.id, admin, key());
    await resolveComplaint(complaint.id, admin, { verdict: "UPHELD", resolutionType: "REDO", refundCents: 0, reply: "按已核对材料，安排重新服务。", idempotencyKey: key() });
    expect((await prisma.providerProfile.findUniqueOrThrow({ where: { id: ids.provider } })).upheldComplaintCount).toBe(1);
    await reopenComplaint(complaint.id, { id: ids.owner }, key());
    await resolveComplaint(complaint.id, admin, { verdict: "UPHELD", resolutionType: "REDO", refundCents: 0, reply: "再次核对后维持结论。", idempotencyKey: key() });
    expect((await prisma.providerProfile.findUniqueOrThrow({ where: { id: ids.provider } })).upheldComplaintCount).toBe(1);
    await prisma.complaint.update({ where: { id: complaint.id }, data: { answeredAt: new Date(Date.now() - 73 * 60 * 60 * 1000) } });
    expect((await readPartyComplaint(complaint.id, { id: ids.owner })).status).toBe("CLOSED");
    expect((await readPartyComplaint(complaint.id, { id: ids.owner })).status).toBe("CLOSED");
    expect(await prisma.orderEventV13.count({ where: { orderId: ids.order, eventType: "COMPLAINT_AUTO_CLOSED", payload: { path: ["complaintId"], equals: complaint.id } } })).toBe(1);
  });

  it("服务方可申诉，外人不能提交，旧订单超过七天不能新建", async () => {
    await expect(createComplaint({ id: ids.outsider }, input())).rejects.toMatchObject({ code: "FORBIDDEN" });
    const appeal = await createComplaint({ id: ids.sitter }, input({ category: "FEE_DISPUTE", description: "对核验结论有异议。" }));
    expect(appeal.complainantRole).toBe("SITTER");
    await withdrawComplaint(appeal.id, { id: ids.sitter }, key());
    await prisma.order.update({ where: { id: ids.order }, data: { status: "COMPLETED" } });
    await expect(createComplaint({ id: ids.owner }, input())).rejects.toMatchObject({ code: "CONFLICT" });
  });
});
