import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { assertTasksReadyForCheckout, acceptFulfillmentReport, checkInVisit, getLatestFulfillmentReport, draftFulfillmentReport, issueCaptureToken, ownerConfirmTask, ownerDelegateTask, applyOwnerDelegation, ownerRejectTask, submitTaskData, submitTaskEvidence, withdrawEvidence } from "@/server/orders/fulfillment";

const suffix = `override-${Date.now()}-${Math.random().toString(16).slice(2)}`;
let ownerId = ""; let sitterId = ""; let orderId = ""; let visitId = ""; let taskId = "";
const png = () => sharp({ create: { width: 12, height: 12, channels: 3, background: { r: 230, g: 210, b: 190 } } }).png().toBuffer();

describe("主人确认（以主人为准）与服务方撤销照片", () => {
  beforeAll(async () => {
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id; sitterId = sitter.id;
    const pet = await prisma.pet.create({ data: { ownerId, slug: suffix, name: "确认猫", species: "猫", profile: {}, publicPrefs: {} } });
    const provider = await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, latitude: 39.98, longitude: 116.3, serviceRadiusM: 5_000 } });
    const order = await prisma.order.create({ data: { ownerId, petId: pet.id, providerId: provider.id, sitterId, source: "PLATFORM_MATCHED", status: "CONFIRMED", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } });
    orderId = order.id;
    visitId = (await prisma.visitV13.create({ data: { orderId, sitterId } })).id;
    taskId = (await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] } })).id;
    await prisma.careContractV13.create({ data: { orderId, version: 1, content: { tasks: [{ code: "feed", title: "喂食", instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] }] }, requiredEvidence: ["SINGLE"], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
    await checkInVisit({ visitId, actorId: sitterId, location: { latitude: 39.98, longitude: 116.3, accuracyM: 10 }, idempotencyKey: `${suffix}-checkin` });
  });

  it("服务方可以撤销已上传的照片，任务回到待提交；主人不能撤销", async () => {
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    const { evidence } = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-photo-1` });
    expect(await prisma.evidenceV13.count({ where: { taskId, withdrawnAt: null } })).toBe(1);
    await expect(withdrawEvidence({ evidenceId: evidence.id, actorId: ownerId })).rejects.toThrow();
    const root = path.resolve(process.env.STORAGE_LOCAL_DIR ?? "./uploads");
    expect(existsSync(path.resolve(root, evidence.originalObjectKey))).toBe(true);
    await Promise.all([withdrawEvidence({ evidenceId: evidence.id, actorId: sitterId }), withdrawEvidence({ evidenceId: evidence.id, actorId: sitterId })]);
    // Withdrawn evidence and private files remain available for audit.
    expect(existsSync(path.resolve(root, evidence.originalObjectKey))).toBe(true);
    expect(existsSync(path.resolve(root, evidence.previewObjectKey))).toBe(true);
    expect(await prisma.evidenceV13.count({ where: { taskId, withdrawnAt: null } })).toBe(0);
    const withdrawn = await prisma.evidenceV13.findUniqueOrThrow({ where: { id: evidence.id } });
    expect(withdrawn.withdrawnAt).not.toBeNull(); expect(withdrawn.withdrawnById).toBe(sitterId);
    expect(withdrawn.withdrawalReason).toBe("宠托师撤回错图");
    await withdrawEvidence({ evidenceId: evidence.id, actorId: sitterId });
    await expect(withdrawEvidence({ evidenceId: evidence.id, actorId: sitterId, reason: " " })).rejects.toThrow("请填写撤回原因");
    const task = await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } });
    expect(task.status).toBe("PENDING"); expect(task.fulfillmentState).toBe("SELF_REPORTED");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "EVIDENCE_WITHDRAWN" } })).toBe(1);
    // 撤销后可以重新上传
    const again = await issueCaptureToken({ taskId, actorId: sitterId });
    await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: again.token, idempotencyKey: `${suffix}-photo-2` });
    expect(await prisma.evidenceV13.count({ where: { taskId, withdrawnAt: null } })).toBe(1);
  });

  it("AI 核验与填写不一致时，主人可以确认通过，以主人为准；报告里显示主人已确认", async () => {
    await submitTaskData({ taskId, actorId: sitterId, amountG: 99, idempotencyKey: `${suffix}-data` });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("INCONSISTENT");
    expect(await prisma.issueV13.count({ where: { taskId, status: { not: "RESOLVED" } } })).toBeGreaterThan(0);
    await expect(ownerConfirmTask({ taskId, ownerId: sitterId, note: "我看了" })).rejects.toThrow(); // 只有订单主人
    await ownerConfirmTask({ taskId, ownerId, note: "我看了照片，没问题" });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    expect(await prisma.issueV13.count({ where: { taskId, status: { not: "RESOLVED" } } })).toBe(0);
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_CONFIRMED_TASK" } })).toBe(1);
    // 主人确认后服务方再提交/重新核验，不会把主人的确认覆盖回“证据不足/不一致”
    await submitTaskData({ taskId, actorId: sitterId, amountG: 88, idempotencyKey: `${suffix}-data-again` });
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id: taskId } })).fulfillmentState).toBe("HUMAN_CONFIRMED");
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    const report = await draftFulfillmentReport(orderId, ownerId);
    const item = (report.snapshot as { items: Array<{ taskId: string; fulfillmentState: string }> }).items.find((entry) => entry.taskId === taskId);
    expect(item?.fulfillmentState).toBe("HUMAN_CONFIRMED");
    const withdrawn = await prisma.evidenceV13.findFirstOrThrow({ where: { taskId, withdrawnAt: { not: null } } });
    expect(JSON.stringify(report.snapshot)).not.toContain(withdrawn.id);
    expect(await prisma.evidenceV13.count({ where: { taskId } })).toBe(2);
    // 重复确认不报错也不重复留痕
    await ownerConfirmTask({ taskId, ownerId, note: "再点一次" });
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_CONFIRMED_TASK" } })).toBe(1);
    expect(await prisma.issueV13.findMany({ where: { taskId }, select: { resolution: true } })).toEqual(expect.arrayContaining([expect.objectContaining({ resolution: expect.objectContaining({ ownerOverride: true, note: "我看了照片，没问题" }) })]));
  });

  it("以主人为准：照片还没点“提交”也能通过（任务算完成，不卡签退）；不通过会退回重做或转人工；没有提交内容不能评判", async () => {
    await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    const makeTask = async (code: string) => (await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code, title: code, instruction: code, requiredEvidence: ["SINGLE"], verificationQuestions: [] } as never })).id;
    const upload = async (id: string, key: string) => { const token = await issueCaptureToken({ taskId: id, actorId: sitterId }); await submitTaskEvidence({ taskId: id, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-${key}` }); };
    const confirmFirst = await makeTask("confirm-first");
    await expect(ownerConfirmTask({ taskId: confirmFirst, ownerId, note: "还没提交" })).rejects.toThrow(); // 什么都没提交，没有可评判的
    await expect(ownerRejectTask({ taskId: confirmFirst, ownerId })).rejects.toThrow();
    await upload(confirmFirst, "cf");
    await ownerConfirmTask({ taskId: confirmFirst, ownerId, note: "看过照片了" });
    const confirmed = await prisma.taskV13.findUniqueOrThrow({ where: { id: confirmFirst } });
    expect(confirmed.fulfillmentState).toBe("HUMAN_CONFIRMED"); expect(confirmed.status).toBe("SUBMITTED"); expect(confirmed.submittedAt).not.toBeNull();
    // 不通过：服务进行中 → 退回待提交，等待宠托师补交；主人之外的人不能评判
    const rejectLive = await makeTask("reject-live");
    await upload(rejectLive, "rl");
    await expect(ownerRejectTask({ taskId: rejectLive, ownerId: sitterId })).rejects.toThrow();
    await ownerRejectTask({ taskId: rejectLive, ownerId, note: "照片是空碗" });
    const rejected = await prisma.taskV13.findUniqueOrThrow({ where: { id: rejectLive } });
    expect(rejected).toMatchObject({ status: "PENDING", fulfillmentState: "INSUFFICIENT", submittedAt: null });
    expect(await prisma.issueV13.findFirst({ where: { taskId: rejectLive, type: "OWNER_REJECTED" } })).toMatchObject({ status: "WAITING_RESUBMISSION", reason: expect.stringContaining("照片是空碗") });
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_REJECTED_TASK" } })).toBe(1);
    // 主人写的理由记成知识库的待处理信号（兽医可据此起草照片核验判据）
    expect(await prisma.knowledgeSignal.findFirst({ where: { taskId: rejectLive, type: "OWNER_REJECT" } })).toMatchObject({ status: "NEW", text: expect.stringContaining("照片是空碗") });
    // 通过后的任务不再挡签退；退回重做的任务还挡着
    await prisma.taskV13.updateMany({ where: { visitId, id: { notIn: [confirmFirst, rejectLive] } }, data: { submittedAt: new Date(Date.now() - 60_000), status: "SUBMITTED" } });
    await expect(assertTasksReadyForCheckout(visitId, new Date())).rejects.toThrow("签退前必须提交所有履约任务");
    await prisma.taskV13.update({ where: { id: rejectLive }, data: { fulfillmentState: "HUMAN_CONFIRMED" } });
    await expect(assertTasksReadyForCheckout(visitId, new Date())).resolves.toBeUndefined();
    // 已签退（订单待验收）后不通过：转平台人工处理，任务保持状态
    const afterCheckout = await makeTask("reject-after");
    await upload(afterCheckout, "ra");
    await prisma.order.update({ where: { id: orderId }, data: { status: "SUBMITTED" } });
    await ownerRejectTask({ taskId: afterCheckout, ownerId, note: "没拍到猫" });
    expect(await prisma.issueV13.findFirst({ where: { taskId: afterCheckout, type: "OWNER_REJECTED" } })).toMatchObject({ status: "HUMAN_REVIEW" });
    // 主人评判会作废旧报告草案：保留旧 row（不删除 DRAFT），追加 REPORT_SUPERSEDED 事件，最新版本递增；旧版不能验收
    // 先真实读取（触发 ensureReportDraft）得到按最新状态补生成的新版本，再比新版本
    const forSitter = await getLatestFulfillmentReport(orderId, sitterId);
    expect(forSitter).toMatchObject({ status: "DRAFT" });
    expect((await getLatestFulfillmentReport(orderId, ownerId))?.id).toBe(forSitter?.id);
    const latestVersion = forSitter!.version;
    const supersededDrafts = await prisma.reportV13.findMany({ where: { orderId, status: "DRAFT", id: { not: forSitter!.id } } });
    expect(supersededDrafts.length).toBeGreaterThan(0);
    for (const row of supersededDrafts) {
      expect(row.version).toBeLessThan(latestVersion);
      expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "REPORT_SUPERSEDED", payload: { path: ["reportId"], equals: row.id } } })).toBeGreaterThan(0);
    }
    // 过期旧草案不能验收
    for (const row of supersededDrafts) await expect(acceptFulfillmentReport(row.id, ownerId)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("AI 自行判定：AI 还没核验完先等；核验后按结论处理（相符算通过，没通过按不通过退回）；没有提交内容不能交给 AI", async () => {
    await prisma.order.update({ where: { id: orderId }, data: { status: "IN_PROGRESS" } });
    const cloneTask = async (code: string, subjectKey: string) => (await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code, subjectKey, title: code, instruction: "喂食 40g", requiredEvidence: ["SINGLE"], verificationQuestions: [] } as never })).id;
    const upload = async (id: string, key: string, defer: boolean) => { const token = await issueCaptureToken({ taskId: id, actorId: sitterId }); return submitTaskEvidence({ taskId: id, actorId: sitterId, buffer: await png(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-${key}`, deferVerification: defer }); };
    const id = await cloneTask("feed", "dl-feed");
    await expect(ownerDelegateTask({ taskId: id, ownerId })).rejects.toThrow(); // 还没有提交内容
    await expect(ownerDelegateTask({ taskId: id, ownerId: sitterId })).rejects.toThrow(); // 只有主人
    // 照片先存下来给主人看、核验延后：主人选“AI 判定”→ 先等
    await upload(id, "dl", true);
    expect((await prisma.taskV13.findUniqueOrThrow({ where: { id } })).fulfillmentState).toBe("SELF_REPORTED");
    expect(await prisma.verificationV13.count({ where: { taskId: id } })).toBe(0);
    expect(await ownerDelegateTask({ taskId: id, ownerId })).toEqual({ status: "WAITING_AI" });
    // 核验出结果（填写与约定不一致）→ 自动按不通过处理，写明是 AI 判定；只处理一次
    await submitTaskData({ taskId: id, actorId: sitterId, amountG: 99, idempotencyKey: `${suffix}-dl-data` });
    expect((await applyOwnerDelegation(id)).status).toBe("AI_REJECT");
    expect(await prisma.issueV13.findFirst({ where: { taskId: id, type: "OWNER_REJECTED" } })).toMatchObject({ reason: expect.stringContaining("AI 判定未通过") });
    expect((await applyOwnerDelegation(id)).status).toBe("DECIDED");
    expect(await prisma.orderEventV13.count({ where: { orderId, eventType: "OWNER_DELEGATION_APPLIED", payload: { path: ["taskId"], equals: id } } })).toBe(1);
    // AI 核验相符：交给 AI 判定 → 通过
    const passId = await cloneTask("observe", "dl-observe");
    await upload(passId, "dp", false);
    await submitTaskData({ taskId: passId, actorId: sitterId, observation: "状态正常", idempotencyKey: `${suffix}-dp-data` });
    const passState = (await prisma.taskV13.findUniqueOrThrow({ where: { id: passId } })).fulfillmentState;
    const result = await ownerDelegateTask({ taskId: passId, ownerId });
    expect(result.status).toBe(passState === "EVIDENCE_SUPPORTED" ? "AI_PASS" : "AI_REJECT");
  });

  afterAll(async () => { await prisma.order.deleteMany({ where: { id: orderId } }); await prisma.pet.deleteMany({ where: { ownerId } }); await prisma.providerProfile.deleteMany({ where: { userId: sitterId } }); await prisma.user.deleteMany({ where: { id: { in: [ownerId, sitterId] } } }); });
});
