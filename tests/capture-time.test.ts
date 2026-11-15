import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { prisma } from "@/server/db";
import { MAX_CAPTURE_SKEW_MS, MIN_BEFORE_AFTER_GAP_MS, evaluateCaptureTimes, normalizeCapturedAt, type TimedEvidence } from "@/server/orders/capture-time";
import { issueCaptureToken, submitTaskEvidence } from "@/server/orders/fulfillment";
import { photoWithTime } from "../e2e/support/exif";

const require = createRequire(import.meta.url);
const Photo = require("../public/pet-world-photo.js") as {
  readExifDate: (buffer: ArrayBuffer) => Date | null;
  captureTimeOf: (file: { lastModified: number }, buffer: ArrayBuffer | null, now: Date) => { at: Date; source: string } | null;
  formatTime: (date: Date) => string;
};
const toArrayBuffer = (buffer: Buffer) => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
const now = new Date("2030-01-02T01:00:00.000Z");
const at = (secondsAgo: number) => new Date(now.getTime() - secondsAgo * 1000);
const ev = (role: string, shot: Date | null, extra: Partial<TimedEvidence> = {}): TimedEvidence => ({ evidenceRole: role, sourceState: "SYSTEM_CAMERA", capturedAt: shot, receivedAt: now, ...extra });

describe("拍摄时间规则（纯函数）", () => {
  it("拍摄时间必须合法且不晚于现在 2 分钟以上", () => {
    expect(normalizeCapturedAt(undefined, now)).toBeNull();
    expect(normalizeCapturedAt("不是时间", now)).toBeNull();
    expect(normalizeCapturedAt(new Date(now.getTime() + 60_000).toISOString(), now)).not.toBeNull();
    expect(normalizeCapturedAt(new Date(now.getTime() + 5 * 60_000).toISOString(), now)).toBeNull();
  });
  it("前后图不同时间：间隔不足 20 秒证据不足，足够则通过并记下间隔", () => {
    const close = evaluateCaptureTimes([ev("BEFORE", at(60)), ev("AFTER", at(60 - 10))]);
    expect(close).toMatchObject({ state: "INSUFFICIENT", findings: ["PHOTO_TIMES_NOT_DISTINCT"] });
    const same = evaluateCaptureTimes([ev("BEFORE", at(30)), ev("AFTER", at(30))]);
    expect(same.state).toBe("INSUFFICIENT");
    const ok = evaluateCaptureTimes([ev("BEFORE", at(300)), ev("AFTER", at(60))]);
    expect(ok.state).toBeUndefined(); expect(ok.findings).toEqual(["PHOTO_TIMES_DISTINCT:240s"]);
    expect(MIN_BEFORE_AFTER_GAP_MS).toBe(20_000);
  });
  it("取同一角色最新一张：补拍的后图晚于前图就通过", () => {
    expect(evaluateCaptureTimes([ev("BEFORE", at(300)), ev("AFTER", at(290)), ev("AFTER", at(10))]).state).toBeUndefined();
  });
  it("相机类照片的拍摄时间与服务器接收时间相差超过 10 分钟 → 与约定不一致", () => {
    const skewed = evaluateCaptureTimes([ev("SINGLE", new Date(now.getTime() - MAX_CAPTURE_SKEW_MS - 1000))]);
    expect(skewed).toMatchObject({ state: "INCONSISTENT", findings: ["CAPTURE_TIME_SKEW:SINGLE"] });
    expect(evaluateCaptureTimes([ev("SINGLE", at(120))]).state).toBeUndefined();
  });
  it("相册演示上传和没有拍摄时间的照片不强制，只记“未核验”", () => {
    expect(evaluateCaptureTimes([ev("SINGLE", new Date("2020-01-01"), { sourceState: "SUPPLEMENTAL_UPLOAD" })])).toEqual({ findings: [] });
    expect(evaluateCaptureTimes([ev("BEFORE", null), ev("AFTER", null)])).toEqual({ findings: ["PHOTO_TIME_UNVERIFIED"] });
    expect(evaluateCaptureTimes([ev("BEFORE", new Date("2020-01-01"), { sourceState: "SUPPLEMENTAL_UPLOAD" }), ev("AFTER", new Date("2020-01-01"), { sourceState: "SUPPLEMENTAL_UPLOAD" })]).state).toBeUndefined();
  });
});

describe("手机端读取照片拍摄时间（水印相机/系统相机的 EXIF）", () => {
  it("读出 EXIF 拍摄时间，读不到时退回文件修改时间，晚于现在的一律不信", async () => {
    const shot = new Date(2026, 10, 15, 16, 6, 32);
    const buffer = await photoWithTime(shot, { r: 1, g: 2, b: 3 });
    expect(Photo.readExifDate(toArrayBuffer(buffer))?.getTime()).toBe(shot.getTime());
    const current = new Date(2026, 10, 15, 16, 7, 0);
    expect(Photo.captureTimeOf({ lastModified: 0 }, toArrayBuffer(buffer), current)).toMatchObject({ source: "EXIF" });
    expect(Photo.captureTimeOf({ lastModified: current.getTime() - 5000 }, null, current)).toMatchObject({ source: "FILE_MODIFIED" });
    expect(Photo.captureTimeOf({ lastModified: current.getTime() + 3_600_000 }, null, current)).toBeNull();
    const future = await photoWithTime(new Date(current.getTime() + 3_600_000), { r: 1, g: 2, b: 3 });
    expect(Photo.captureTimeOf({ lastModified: 0 }, toArrayBuffer(future), current)).toBeNull();
    expect(Photo.readExifDate(new Uint8Array([1, 2, 3, 4]).buffer)).toBeNull();
  });
  it("时间按北京时间显示", () => { expect(Photo.formatTime(new Date("2030-01-02T01:02:03.000Z"))).toBe("2030-01-02 09:02:03"); });
});

describe("拍摄时间入库与核验（数据库）", () => {
  const suffix = `capture-time-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const saved = { VISION_VERIFY: process.env.VISION_VERIFY, DEMO_MODE: process.env.DEMO_MODE };
  let ownerId = ""; let sitterId = ""; let petId = ""; let providerId = ""; let orderId = ""; let visitId = "";
  beforeAll(async () => {
    process.env.VISION_VERIFY = "off"; process.env.DEMO_MODE = "true";
    ownerId = (await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } })).id;
    sitterId = (await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } })).id;
    petId = (await prisma.pet.create({ data: { ownerId, slug: suffix, name: "时间猫", species: "猫", profile: {}, publicPrefs: {} } })).id;
    providerId = (await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } })).id;
    orderId = (await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } })).id;
    visitId = (await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt: new Date(Date.now() - 3_600_000) } })).id;
  });
  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
    if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
    if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
    if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
    if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
  });
  let n = 0;
  async function task(code: string, roles: string[]) {
    // 每个任务一条独立的上门记录（同一上门记录里任务代码唯一）
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt: new Date(Date.now() - 3_600_000) } });
    visitId = visit.id;
    return (await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code, title: code, instruction: "按约定执行", requiredEvidence: roles, verificationQuestions: [] } })).id;
  }
  async function submit(taskId: string, role: "BEFORE" | "AFTER" | "SINGLE", capturedSecondsAgo: number | null, source: "CAMERA" | "SYSTEM_CAMERA" | "DEMO_UPLOAD" = "SYSTEM_CAMERA", extra: { capturedAt?: string } = {}) {
    n += 1;
    const shot = capturedSecondsAgo === null ? undefined : new Date(Date.now() - capturedSecondsAgo * 1000);
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    return submitTaskEvidence({ taskId, actorId: sitterId, buffer: await photoWithTime(shot ?? new Date(), { r: n * 7 % 255, g: n * 13 % 255, b: n * 29 % 255 }), mimeType: "image/jpeg", evidenceRole: role, captureToken: token.token, idempotencyKey: `${suffix}-${n}`, source,
      ...(shot ? { capturedAt: shot.toISOString(), capturedAtSource: "EXIF" as const } : {}), ...extra });
  }

  it("系统相机照片记下拍摄时间和来源；前后图太接近要求重拍，间隔够了通过", async () => {
    const taskId = await task("WATER", ["BEFORE", "AFTER"]);
    const before = await submit(taskId, "BEFORE", 300);
    expect(before.evidence).toMatchObject({ sourceState: "SYSTEM_CAMERA", capturedAtSource: "EXIF" });
    expect(before.evidence.capturedAt).toBeInstanceOf(Date);
    const tooClose = await submit(taskId, "AFTER", 295);
    expect(tooClose.verification.fulfillmentState).toBe("INSUFFICIENT");
    expect(JSON.stringify(tooClose.verification.ruleFindings)).toContain("PHOTO_TIMES_NOT_DISTINCT");
    expect(tooClose.verification.reason).toContain("拍摄时间需要不同");
    const fixed = await submit(taskId, "AFTER", 20);
    expect(fixed.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(JSON.stringify(fixed.verification.ruleFindings)).toMatch(/PHOTO_TIMES_DISTINCT:\d+s/);
  });
  it("拍摄时间与服务器接收时间相差超过 10 分钟 → 与约定不一致", async () => {
    const taskId = await task("FEED", ["SINGLE"]);
    const result = await submit(taskId, "SINGLE", 30 * 60);
    expect(result.verification.fulfillmentState).toBe("INCONSISTENT");
    expect(JSON.stringify(result.verification.ruleFindings)).toContain("CAPTURE_TIME_SKEW:SINGLE");
  });
  it("晚于当前时间的拍摄时间被拒绝；相册演示上传不强制拍摄时间", async () => {
    const taskId = await task("FEED", ["SINGLE"]);
    await expect(submit(taskId, "SINGLE", null, "SYSTEM_CAMERA", { capturedAt: new Date(Date.now() + 3_600_000).toISOString() })).rejects.toThrow("晚于当前时间");
    const demo = await submit(taskId, "SINGLE", 3 * 24 * 3600, "DEMO_UPLOAD");
    expect(demo.evidence.sourceState).toBe("SUPPLEMENTAL_UPLOAD"); expect(demo.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
  });
  it("没有拍摄时间（旧接口、纯接口上传）照常通过，只记“拍摄时间未核验”", async () => {
    const taskId = await task("FEED", ["SINGLE"]);
    const result = await submit(taskId, "SINGLE", null, "CAMERA");
    expect(result.evidence.capturedAt).toBeNull(); expect(result.verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(JSON.stringify(result.verification.ruleFindings)).toContain("PHOTO_TIME_UNVERIFIED");
  });
});
