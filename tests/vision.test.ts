import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/server/db";
import { verifyTask } from "@/server/orders/fulfillment";
import { buildCareContractTemplate } from "@/server/ai/care-contract";
import { createLlmAdapter, type LlmAdapter, type LlmRequest } from "@/server/ai/llm";
import { inspectEvidenceImage, photoChecksFromContract, visionVerificationEnabled } from "@/server/ai/vision";
import { careInput } from "./fixtures/b3";

const syntheticKey = "sk-synthetic-vision-test-key-0000000000";
const png = () => sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 180, b: 150 } } }).png().toBuffer();
function chatReply(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }), { status: 200 });
}
function visionAdapter(reply: (request: LlmRequest) => string): LlmAdapter & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  return { mode: "real", provider: "opendev", model: "qwen3-omni-flash", supportsImages: true, requests,
    async complete(request: LlmRequest) {
      requests.push(request);
      return { mode: "real", provider: "opendev", model: "qwen3-omni-flash", supportsImages: true, content: reply(request), toolCalls: [], finishReason: "stop" };
    },
    async *stream() { throw new Error("not used"); },
  } as unknown as LlmAdapter & { requests: LlmRequest[] };
}
const subject = { evidenceId: "evidence-1", role: "SINGLE", subject: "盛好猫粮的猫碗" };

describe("vision relevance check (unit)", () => {
  it("is off unless VISION_VERIFY is explicitly on", () => {
    expect(visionVerificationEnabled({})).toBe(false);
    expect(visionVerificationEnabled({ VISION_VERIFY: "off" })).toBe(false);
    expect(visionVerificationEnabled({ VISION_VERIFY: "on" })).toBe(true);
  });
  it("sends the image as an image_url part with only the subject, never an address", async () => {
    const adapter = visionAdapter(() => JSON.stringify({ relevance: "RELEVANT", observed_objects: ["猫碗", "猫粮"], reason: "图片明显展示一个盛有猫粮的碗" }));
    const result = await inspectEvidenceImage({ ...subject, taskTitle: "按约定喂食", image: await png(), adapter });
    expect(result).toMatchObject({ relevance: "RELEVANT", mode: "model", modelVersion: "qwen3-omni-flash", observedObjects: ["猫碗", "猫粮"] });
    const user = adapter.requests[0].messages[1].content;
    expect(Array.isArray(user) && user.some((part) => part.type === "image_url" && part.image_url.url.startsWith("data:image/webp;base64,"))).toBe(true);
    expect(JSON.stringify(adapter.requests[0].messages[1])).not.toMatch(/地址|门牌|电话|address/i);
  });
  it("returns IRRELEVANT when the model says so and keeps the reason bounded", async () => {
    const adapter = visionAdapter(() => JSON.stringify({ relevance: "IRRELEVANT", observed_objects: ["沙发"], reason: "图片里是沙发，没有看到猫碗" }));
    expect(await inspectEvidenceImage({ ...subject, image: await png(), adapter })).toMatchObject({ relevance: "IRRELEVANT", mode: "model" });
  });
  it("drops model claims beyond the evidence (fraud, already ate, diagnosis)", async () => {
    const adapter = visionAdapter(() => JSON.stringify({ relevance: "RELEVANT", observed_objects: ["猫碗"], reason: "猫已经进食，这张图看起来是合成的造假图" }));
    const result = await inspectEvidenceImage({ ...subject, image: await png(), adapter });
    expect(result.reason).toBe("模型描述包含超出图片证据的结论，已省略"); expect(result.reason).not.toMatch(/造假|进食/);
  });
  it("any failure becomes UNKNOWN / unavailable and never throws", async () => {
    const image = await png();
    const bad = visionAdapter(() => "not json");
    expect(await inspectEvidenceImage({ ...subject, image, adapter: bad })).toMatchObject({ relevance: "UNKNOWN", mode: "unavailable", fallbackReason: "MODEL_OUTPUT_UNAVAILABLE" });
    expect(bad.requests).toHaveLength(2); // 一次重试
    const noImages = { ...visionAdapter(() => "{}"), supportsImages: false } as unknown as LlmAdapter;
    expect(await inspectEvidenceImage({ ...subject, image, adapter: noImages })).toMatchObject({ mode: "unavailable", fallbackReason: "IMAGE_UNSUPPORTED" });
    const fake = createLlmAdapter({ env: { AI_MODE: "fake" }, purpose: "vision" });
    expect(await inspectEvidenceImage({ ...subject, image, adapter: fake })).toMatchObject({ mode: "unavailable", fallbackReason: "AI_MODE_FAKE" });
    expect(await inspectEvidenceImage({ ...subject, image, env: {} })).toMatchObject({ mode: "unavailable", fallbackReason: "VISION_DISABLED" });
    expect(await inspectEvidenceImage({ ...subject, image, env: { VISION_VERIFY: "on" } })).toMatchObject({ mode: "unavailable", fallbackReason: "MISSING_API_KEY" });
    expect(await inspectEvidenceImage({ ...subject, image: Buffer.alloc(0), adapter: visionAdapter(() => "{}") })).toMatchObject({ fallbackReason: "IMAGE_SIZE_UNSUPPORTED" });
  });
  it("reads photo checks from the contract itself (role and subject), by task code", () => {
    const draft = buildCareContractTemplate(careInput());
    expect(photoChecksFromContract(draft, "FEED")).toEqual([{ checkId: "FEED-PHOTO", role: "SINGLE", subject: "盛好猫粮的猫碗" }]);
    expect(photoChecksFromContract(draft, "WATER").map((item) => item.role)).toEqual(["BEFORE", "AFTER"]);
    expect(photoChecksFromContract(draft, "CHECKIN")).toEqual([]);
    expect(photoChecksFromContract(null, "FEED")).toEqual([]);
  });
});

describe("vision in the verification loop (database)", () => {
  const suffix = `vision-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const saved = { VISION_PROVIDER: process.env.VISION_PROVIDER, VISION_MODEL: process.env.VISION_MODEL, LLM_DAILY_MODEL_CALLS: process.env.LLM_DAILY_MODEL_CALLS, LLM_MAX_MODEL_CALLS_PER_ORDER: process.env.LLM_MAX_MODEL_CALLS_PER_ORDER, VISION_VERIFY: process.env.VISION_VERIFY, AI_MODE: process.env.AI_MODE, OPENDEV_API_KEY: process.env.OPENDEV_API_KEY, STORAGE_LOCAL_DIR: process.env.STORAGE_LOCAL_DIR };
  let root = ""; let ownerId = ""; let sitterId = ""; let petId = ""; let providerId = ""; let orderId = ""; let visitId = "";
  const taskIds: string[] = [];

  beforeAll(async () => {
    delete process.env.VISION_PROVIDER;
    delete process.env.VISION_MODEL;
    root = await mkdtemp(path.join(os.tmpdir(), "vision-test-"));
    process.env.STORAGE_LOCAL_DIR = root;
    const owner = await prisma.user.create({ data: { displayName: `${suffix}-owner`, phone: `${suffix}-owner` } });
    const sitter = await prisma.user.create({ data: { displayName: `${suffix}-sitter`, phone: `${suffix}-sitter` } });
    ownerId = owner.id; sitterId = sitter.id;
    petId = (await prisma.pet.create({ data: { ownerId, slug: suffix, name: "核验猫", species: "猫", profile: {}, publicPrefs: {} } })).id;
    providerId = (await prisma.providerProfile.create({ data: { userId: sitterId, type: "individual", serviceTypes: ["PET_HOME_VISIT"], species: ["猫"], districts: ["海淀区"], priceText: "示例", bio: suffix, status: "approved", isListed: true, linkedPublicPetIds: [], demoFlag: true } })).id;
    orderId = (await prisma.order.create({ data: { ownerId, petId, providerId, sitterId, source: "PLATFORM_MATCHED", status: "IN_PROGRESS", priceCents: 4_500, pricingSnapshot: { serviceLocation: { latitude: 39.98, longitude: 116.3 } } } })).id;
    visitId = (await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt: new Date(Date.now() - 60_000) } })).id;
    const content = { tasks: [{ code: "FEED", checks: [{ id: "FEED-PHOTO", capability: "PHOTO_CAPTURE", params: { role: "SINGLE", subject: "盛好猫粮的猫碗" } }] }, { code: "WATER", checks: [{ id: "WATER-BEFORE", capability: "PHOTO_CAPTURE", params: { role: "BEFORE", subject: "换水前的容器" } }] }] };
    await prisma.careContractV13.create({ data: { orderId, version: 1, content, requiredEvidence: ["SINGLE"], verificationQuestions: [], contractHash: `${suffix}-contract`, approvalStatus: "ACTIVE" } });
  });
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    if (orderId) await prisma.order.delete({ where: { id: orderId } }).catch(() => undefined);
    if (providerId) await prisma.providerProfile.delete({ where: { id: providerId } }).catch(() => undefined);
    if (petId) await prisma.pet.delete({ where: { id: petId } }).catch(() => undefined);
    if (ownerId) await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
    if (sitterId) await prisma.user.delete({ where: { id: sitterId } }).catch(() => undefined);
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function feedTask(label: string) { return photoTask("FEED", "SINGLE", label); }
  async function photoTask(code: string, role: "SINGLE" | "BEFORE", label: string) {
    // 每个用例一个独立的 FEED 任务；证据是一张真实写入存储的展示图。
    const other = await prisma.visitV13.create({ data: { orderId, sitterId, checkinAt: new Date(Date.now() - 60_000) } });
    visitId = other.id;
    const task = await prisma.taskV13.create({ data: { orderId, visitId, contractVersion: 1, code, title: code === "FEED" ? "按约定喂食" : "换水", instruction: "按约定执行", requiredEvidence: [role], verificationQuestions: [] } });
    taskIds.push(task.id);
    const key = `${suffix}/${label}.preview.webp`;
    await mkdir(path.dirname(path.join(root, key)), { recursive: true });
    await writeFile(path.join(root, key), await sharp(await png()).webp().toBuffer());
    await prisma.evidenceV13.create({ data: { orderId, visitId, taskId: task.id, uploaderId: sitterId, sourceState: "IN_APP_CAMERA", evidenceRole: role, originalObjectKey: `${key}.original`, previewObjectKey: key, sha256: `${suffix}-${label}`, byteLength: 100 } });
    return task.id;
  }
  // 测试库里当天累计的真实调用可能已达上限，限额与本组测试无关，所以放开。
  const enable = () => { process.env.LLM_DAILY_MODEL_CALLS = "1000000"; process.env.LLM_MAX_MODEL_CALLS_PER_ORDER = "1000"; process.env.VISION_VERIFY = "on"; process.env.AI_MODE = "real"; process.env.OPENDEV_API_KEY = syntheticKey; };

  it("off by default: photo rules still pass, and the record says the image content was not checked by a model", async () => {
    delete process.env.VISION_VERIFY; process.env.AI_MODE = "real"; process.env.OPENDEV_API_KEY = syntheticKey;
    const fetchSpy = vi.fn(); vi.stubGlobal("fetch", fetchSpy);
    const verification = await verifyTask(await feedTask("off"), sitterId);
    expect(verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(JSON.stringify(verification.ruleFindings)).toContain("VISION_UNAVAILABLE:VISION_DISABLED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("RELEVANT keeps the task supported and records which model looked", async () => {
    enable();
    const fetchSpy = vi.fn(async () => chatReply(JSON.stringify({ relevance: "RELEVANT", observed_objects: ["猫碗"], reason: "图片展示了猫碗" }))); vi.stubGlobal("fetch", fetchSpy);
    const verification = await verifyTask(await feedTask("relevant"), sitterId);
    expect(verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(JSON.stringify(verification.ruleFindings)).toContain("VISION_RELEVANT:盛好猫粮的猫碗");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchSpy.mock.calls[0] as unknown as [string, { body: string }])[1].body));
    expect(body.model).toBe("qwen3-vl-plus");
  });

  it("主视觉模型过载（429）时第二次自动换备用模型，核验仍能正常反馈", async () => {
    enable();
    let calls = 0;
    const fetchSpy = vi.fn(async () => { calls += 1; return calls === 1 ? new Response("overloaded", { status: 429 }) : chatReply(JSON.stringify({ relevance: "RELEVANT", observed_objects: ["猫碗"], reason: "图片展示了猫碗" })); });
    vi.stubGlobal("fetch", fetchSpy);
    const verification = await verifyTask(await feedTask("fallback-model"), sitterId);
    expect(verification.fulfillmentState).toBe("EVIDENCE_SUPPORTED");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const models = fetchSpy.mock.calls.map((call) => JSON.parse(String((call as unknown as [string, { body: string }])[1].body)).model);
    expect(models).toEqual(["qwen3-vl-plus", "qwen3-omni-flash"]);
    expect(JSON.stringify(verification.ruleFindings)).toContain("qwen3-omni-flash");
  });
  it("IRRELEVANT asks for a re-shoot without asserting the pet was not fed", async () => {
    enable();
    vi.stubGlobal("fetch", vi.fn(async () => chatReply(JSON.stringify({ relevance: "IRRELEVANT", observed_objects: ["沙发"], reason: "图片里是沙发" }))));
    const taskId = await feedTask("irrelevant");
    const verification = await verifyTask(taskId, sitterId);
    expect(verification.fulfillmentState).toBe("INSUFFICIENT");
    expect(verification.reason).toContain("结果照片未显示食物，暂不满足本项图片要求，请补充盛粮后的清晰照片");
    expect(verification.reason).not.toContain("尚未喂食");
    expect(JSON.stringify(verification.ruleFindings)).not.toContain("VISION_NOT_FED");
    expect(await prisma.issueV13.count({ where: { taskId, type: "MISSING_EVIDENCE" } })).toBe(1);
  });
  it("UNKNOWN feeding photo goes to human review and never claims empty/full", async () => {
    enable();
    vi.stubGlobal("fetch", vi.fn(async () => chatReply(JSON.stringify({ relevance: "UNKNOWN", observed_objects: [], reason: "图片太暗，看不清碗里" }))));
    const taskId = await feedTask("unknown-feed");
    const dark = await verifyTask(taskId, sitterId);
    expect(dark.fulfillmentState).toBe("HUMAN_REVIEW");
    expect(dark.reason).toContain("照片内容无法判断，等待主人或平台复核，也可补充清晰照片");
    const findings = JSON.stringify(dark.ruleFindings);
    expect(findings).toContain("VISION_UNCLEAR:盛好猫粮的猫碗");
    expect(findings).toContain("qwen3-vl-plus");
    expect(dark.reason).not.toContain("尚未喂食");
    expect(dark.reason).not.toContain("空碗");
    expect(findings).not.toContain("VISION_NOT_FED");
  });
  it("other photos the model cannot judge, or an unavailable model, never block: state unchanged, finding recorded", async () => {
    enable();
    vi.stubGlobal("fetch", vi.fn(async () => chatReply(JSON.stringify({ relevance: "UNKNOWN", observed_objects: [], reason: "图片太暗" }))));
    const water = await verifyTask(await photoTask("WATER", "BEFORE", "unknown-water"), sitterId);
    expect(water.fulfillmentState).toBe("EVIDENCE_SUPPORTED"); expect(JSON.stringify(water.ruleFindings)).toContain("VISION_UNKNOWN");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network down"); }));
    const down = await verifyTask(await feedTask("down"), sitterId);
    expect(down.fulfillmentState).toBe("EVIDENCE_SUPPORTED"); expect(JSON.stringify(down.ruleFindings)).toContain("VISION_UNAVAILABLE");
  });
  it("rerunning the same evidence does not call the model again (idempotent)", async () => {
    enable();
    const fetchSpy = vi.fn(async () => chatReply(JSON.stringify({ relevance: "RELEVANT", observed_objects: ["猫碗"], reason: "ok" }))); vi.stubGlobal("fetch", fetchSpy);
    const taskId = await feedTask("idem");
    const first = await verifyTask(taskId, sitterId); const second = await verifyTask(taskId, sitterId);
    expect(second.id).toBe(first.id); expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("视觉模型输出解析：Qwen 有时把 JSON 包在 ``` 里或前后多字符", () => {
  it("去掉围栏并取第一个 { 到最后一个 }", async () => {
    const { parseModelJson } = await import("@/server/ai/vision");
    expect(parseModelJson('\n{\n  "relevance": "IRRELEVANT",\n  "observed_objects": [],\n  "reason": "容器内无食物"\n}\n```')).toMatchObject({ relevance: "IRRELEVANT" });
    expect(parseModelJson('```json\n{"relevance":"RELEVANT","observed_objects":["猫碗"],"reason":"有猫粮"}\n```')).toMatchObject({ relevance: "RELEVANT" });
    expect(parseModelJson('{"relevance":"UNKNOWN","observed_objects":[],"reason":"x"}')).toMatchObject({ relevance: "UNKNOWN" });
    expect(() => parseModelJson("不是 JSON")).toThrow();
  });
});
