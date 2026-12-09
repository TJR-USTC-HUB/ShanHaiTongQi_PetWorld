import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { createRequire } from "node:module";
import { prisma } from "@/server/db";
import { assertDemoLocationAllowed, demoUploadEnabled, issueCaptureToken, submitTaskEvidence } from "@/server/orders/fulfillment";

const require = createRequire(import.meta.url);
const V = require("../public/pet-world-verification.js") as {
  findingView: (raw: string) => { kind: string; tone: string; icon: string; title: string; detail: string };
  html: (verification: unknown, esc: (value: unknown) => string) => string;
  sourceLabel: (state: string) => string;
  thumb: (evidence: { id: string; sourceState: string; duplicateFlag?: boolean }, esc: (value: unknown) => string) => string;
};
const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

describe("核验记录的展示（手机端共用脚本）", () => {
  it("把视觉核验记录翻成中文：相关 / 不相关 / 无法判断", () => {
    expect(V.findingView("VISION_RELEVANT:盛好猫粮的猫碗（gpt-6-astra；图片展示了猫碗）")).toMatchObject({ kind: "vision", tone: "ok", title: "图片内容检查：与「盛好猫粮的猫碗」相关" });
    const bad = V.findingView("VISION_IRRELEVANT:盛好猫粮的猫碗（gpt-6-astra；图片里是沙发）");
    expect(bad).toMatchObject({ tone: "warn", title: "图片内容检查：没有明显看到「盛好猫粮的猫碗」" }); expect(bad.detail).toContain("请按要求补拍");
    expect(V.findingView("VISION_UNKNOWN:猫碗（gpt-6-astra；图片太暗）")).toMatchObject({ tone: "unknown" });
  });
  it("喂食照片没认出食物时不推断物理未喂食，提示补充符合要求的照片", () => {
    expect(V.findingView("VISION_NOT_FED:盛好猫粮的猫碗（gpt-6-astra；未识别到食物：图片太暗）")).toMatchObject({ tone: "warn", icon: "", title: "照片中未明显看到食物，请补充符合要求的照片", detail: expect.stringContaining("请盛好食物后重新拍摄") });
  });
  it("未经模型核验时如实写明原因，不显示成通过", () => {
    expect(V.findingView("VISION_UNAVAILABLE:VISION_DISABLED（图片内容未经模型核验，只核对了数量、角色和时段）")).toMatchObject({ tone: "off", title: "图片内容未经模型核验", detail: expect.stringContaining("未启用") });
    expect(V.findingView("VISION_UNAVAILABLE:MODEL_DAILY_LIMIT（x）").detail).toContain("额度");
    expect(V.findingView("VISION_UNAVAILABLE:SOMETHING_NEW（x）").detail).toContain("SOMETHING_NEW");
  });
  it("规则类记录也有中文说明，未知文字原样保留", () => {
    expect(V.findingView("MISSING_EVIDENCE").title).toBe("缺少协议要求的证据");
    expect(V.findingView("MODEL_MODE:RULE").title).toBe("文字理解：规则");
    expect(V.findingView("观察文字中的投喂量与协议 40g 不一致").title).toBe("观察文字中的投喂量与协议 40g 不一致");
  });
  it("核验说明里的工具名、字段名、任务编号不展示，换成人话", () => {
    const leaked = V.html({ version: 1, fulfillmentState: "INSUFFICIENT", reason: "FEED 任务提交 SINGLE 照片 (requiredRoles:[SINGLE], missingRoles:[SINGLE]) get_submission(taskId=cmwidx17w03n340rgdz8er04)", ruleFindings: [] }, esc);
    expect(leaked).not.toContain("get_submission"); expect(leaked).not.toContain("requiredRoles"); expect(leaked).toContain("还没有收到该任务所需的照片或记录");
    expect(V.html({ version: 2, fulfillmentState: "INSUFFICIENT", reason: "照片里没有识别到食物，按空碗处理", ruleFindings: [] }, esc)).toContain("照片里没有识别到食物，按空碗处理");
  });
  it("展示块转义内容；来源标签区分站内相机与补充上传", () => {
    const html = V.html({ version: 2, fulfillmentState: "INSUFFICIENT", reason: "<b>缺</b>", ruleFindings: ["VISION_IRRELEVANT:猫碗（m；<script>）"] }, esc);
    expect(html).toContain("核验：证据不足，需要补充"); expect(html).not.toContain("<script>"); expect(html).not.toContain("<b>缺</b>");
    expect(V.html(null, esc)).toBe("");
    expect(V.sourceLabel("CAPTURE_FLOW_BOUND")).toBe("站内相机"); expect(V.sourceLabel("SUPPLEMENTAL_UPLOAD")).toBe("补充上传（非站内相机）");
    expect(V.thumb({ id: "e/1", sourceState: "SUPPLEMENTAL_UPLOAD", duplicateFlag: true }, esc)).toContain("/api/evidences/e%2F1/preview");
  });
});

describe("演示开关", () => {
  const original = process.env.DEMO_MODE;
  afterEach(() => { if (original === undefined) delete process.env.DEMO_MODE; else process.env.DEMO_MODE = original; });
  it("只有 DEMO_MODE=true 才允许演示上传和演示定位", () => {
    expect(demoUploadEnabled({})).toBe(false); expect(demoUploadEnabled({ DEMO_MODE: "false" })).toBe(false); expect(demoUploadEnabled({ DEMO_MODE: "true" })).toBe(true);
    process.env.DEMO_MODE = "false";
    expect(() => assertDemoLocationAllowed(true)).toThrow("仅演示模式"); expect(() => assertDemoLocationAllowed(undefined)).not.toThrow();
    process.env.DEMO_MODE = "true"; expect(() => assertDemoLocationAllowed(true)).not.toThrow();
  });
});

describe("相册演示上传的来源记录（数据库）", () => {
  const suffix = `demo-upload-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const savedDemo = process.env.DEMO_MODE; const savedVision = process.env.VISION_VERIFY;
  let ownerId = ""; let sitterId = ""; let petId = ""; let providerId = ""; let orderId = ""; let taskId = "";
  const image = () => sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 180, b: 150 } } }).png().toBuffer();

  beforeAll(async () => {
    process.env.VISION_VERIFY = "off";
    ownerId = (await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } })).id;
    sitterId = (await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } })).id;
    petId = (await prisma.pet.create({ data: { ownerId, slug: suffix, name: "来源猫", species: "猫", profile: {}, publicPrefs: {} } })).id;
    providerId = (await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } })).id;
    orderId = (await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } })).id;
    const visit = await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt: new Date(Date.now() - 60_000) } });
    taskId = (await prisma.taskV13.create({ data: { orderId, visitId: visit.id, contractVersion: 1, code: "FEED", title: "喂食", instruction: "喂食", requiredEvidence: ["SINGLE"], verificationQuestions: [] } })).id;
  });
  afterAll(async () => {
    for (const [key, value] of Object.entries({ DEMO_MODE: savedDemo, VISION_VERIFY: savedVision })) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
    if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
    if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
    if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
    if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
  });

  it("非演示模式拒绝相册上传，且不消耗采集凭据", async () => {
    process.env.DEMO_MODE = "false";
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    await expect(submitTaskEvidence({ taskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-denied`, source: "DEMO_UPLOAD" })).rejects.toThrow("仅演示模式");
    expect(await prisma.captureTokenV13.count({ where: { taskId, status: "ISSUED" } })).toBe(1);
  });
  it("相册选图在任何模式下都允许，记为补充上传（不当作现场拍摄）", async () => {
    process.env.DEMO_MODE = "false";
    const token = await issueCaptureToken({ taskId, actorId: sitterId });
    const album = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: token.token, idempotencyKey: `${suffix}-album`, source: "ALBUM" });
    expect(album.evidence.sourceState).toBe("SUPPLEMENTAL_UPLOAD");
  });
  it("演示模式的相册上传记为补充上传；站内相机仍记为站内采集流程", async () => {
    process.env.DEMO_MODE = "true";
    const demoToken = await issueCaptureToken({ taskId, actorId: sitterId });
    const demo = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: await image(), mimeType: "image/png", evidenceRole: "SINGLE", captureToken: demoToken.token, idempotencyKey: `${suffix}-demo`, source: "DEMO_UPLOAD" });
    expect(demo.evidence.sourceState).toBe("SUPPLEMENTAL_UPLOAD");
    const camera = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
    const cameraToken = await issueCaptureToken({ taskId, actorId: sitterId });
    const live = await submitTaskEvidence({ taskId, actorId: sitterId, buffer: camera, mimeType: "image/png", evidenceRole: "SINGLE", captureToken: cameraToken.token, idempotencyKey: `${suffix}-camera` });
    expect(live.evidence.sourceState).toBe("CAPTURE_FLOW_BOUND");
  });
});
