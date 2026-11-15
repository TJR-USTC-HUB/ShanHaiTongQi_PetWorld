import { expect, test } from "@playwright/test";
import { prisma } from "../src/server/db";

const base = "http://127.0.0.1:3100";
const key = () => crypto.randomUUID();

test("用户与人工后台会话隔离，售后流程经真实 HTTP 写入并隐藏内部备注", async ({ browser }) => {
  const owner = await browser.newContext();
  const sitter = await browser.newContext();
  const admin = await browser.newContext();
  let orderId = "";
  try {
    const ownerLogin = await owner.request.post(`${base}/api/auth/demo`, { data: { demoKey: "A" } });
    const sitterLogin = await sitter.request.post(`${base}/api/auth/demo`, { data: { demoKey: "B" } });
    expect(ownerLogin.ok()).toBe(true);
    expect(sitterLogin.ok()).toBe(true);
    const ownerId: string = (await ownerLogin.json()).data.user.id;
    const sitterId: string = (await sitterLogin.json()).data.user.id;
    expect((await owner.request.get(`${base}/api/admin/complaints`)).status()).toBe(401);
    const username = process.env.ADMIN_BOOTSTRAP_USERNAME;
    const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
    expect(username && password, "测试管理员凭据应由 E2E 启动脚本注入").toBeTruthy();
    const adminLogin = await admin.request.post(`${base}/api/admin/auth/login`, { data: { username, password } });
    expect(adminLogin.ok()).toBe(true);
    expect((await admin.request.post(`${base}/api/complaints`, { data: { orderId: "forbidden", category: "OTHER", description: "不应通过", mediaIds: [], requestedResolution: "说明", idempotencyKey: key() } })).status()).toBe(401);
    const pet = await prisma.pet.findFirstOrThrow({ where: { ownerId }, select: { id: true } });
    const order = await prisma.order.create({ data: { source: "PLATFORM_MATCHED", ownerId, sitterId, petId: pet.id, status: "IN_PROGRESS", priceCents: 6000 } });
    orderId = order.id;
    const created = await owner.request.post(`${base}/api/complaints`, { data: { orderId, category: "PET_ABNORMAL", description: "宠物状态需要人工核对。", mediaIds: [], requestedResolution: "请说明", idempotencyKey: key() } });
    expect(created.status()).toBe(201);
    const complaintId: string = (await created.json()).data.complaint.id;
    expect((await sitter.request.get(`${base}/api/complaints/${complaintId}`)).ok()).toBe(true);
    const list = await admin.request.get(`${base}/api/admin/complaints`);
    expect((await list.json()).data.complaints.some((row: { id: string }) => row.id === complaintId)).toBe(true);
    const accepted = await admin.request.post(`${base}/api/admin/complaints/${complaintId}/accept`, { data: { idempotencyKey: key() } });
    expect((await accepted.json()).data.complaint.status).toBe("IN_PROGRESS");
    const noteText = `仅后台可见的核对备注 ${key()}`;
    expect((await admin.request.post(`${base}/api/admin/complaints/${complaintId}/messages`, { data: { body: noteText, internal: true, idempotencyKey: key() } })).ok()).toBe(true);
    const ownerView = await owner.request.get(`${base}/api/complaints/${complaintId}`);
    expect(JSON.stringify(await ownerView.json())).not.toContain(noteText);
    const adminView = await admin.request.get(`${base}/api/admin/complaints/${complaintId}`);
    const detail = (await adminView.json()).data.complaint;
    expect(detail.messages.some((message: { body: string; internal: boolean }) => message.internal && message.body === noteText)).toBe(true);
    expect(detail.orderMaterials.order.id).toBe(orderId);
    expect(detail.orderMaterials.order.paidCents).toBe(0);
    const requested = await admin.request.post(`${base}/api/admin/complaints/${complaintId}/request`, { data: { target: "RESPONDENT", message: "请说明现场情况。", idempotencyKey: key() } });
    expect((await requested.json()).data.complaint.status).toBe("WAITING_RESPONDENT");
    const response = await sitter.request.post(`${base}/api/complaints/${complaintId}/messages`, { data: { body: "现场情况已补充。", mediaIds: [], idempotencyKey: key() } });
    expect((await response.json()).data.complaint.status).toBe("IN_PROGRESS");
    const answered = await admin.request.post(`${base}/api/admin/complaints/${complaintId}/resolve`, { data: { verdict: "PARTLY_UPHELD", resolutionType: "EXPLAIN_ONLY", refundCents: 0, reply: "已经核对双方材料。", idempotencyKey: key() } });
    expect((await answered.json()).data.complaint.status).toBe("ANSWERED");
    const closed = await owner.request.post(`${base}/api/complaints/${complaintId}/confirm`, { data: { idempotencyKey: key() } });
    expect((await closed.json()).data.complaint.status).toBe("CLOSED");
  } finally {
    if (orderId) await prisma.order.deleteMany({ where: { id: orderId } });
    await Promise.all([owner.close(), sitter.close(), admin.close()]);
  }
});
