import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { clearAiKeyHubDeviceCache } from "../src/server/ai/aikeyhub";
import { createLlmAdapter } from "../src/server/ai/llm";
import {
  compareBeforeAfterImages,
  inspectEvidenceImage,
} from "../src/server/ai/vision";

// Signed AIKeyHub gateway routing tests: verify the runtime VISION_PROVIDER
// override resolves the right model/flags, that images reach the signed
// transport as data URLs, and that compression failures degrade to
// unavailable (never throw, never fake a success).

const HUB_INPUT_BUDGET_CHARS = 70000;
const tempDirs: string[] = [];

function createTestDeviceFile() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "shtq-vision-routing-"));
  tempDirs.push(dir);
  const { privateKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const devicePath = path.join(dir, "device.json");
  writeFileSync(
    devicePath,
    JSON.stringify({
      version: 1,
      hub_url: "https://ai.example.test",
      project_id: "shanhai-tongqi",
      device_id: "dev-vision-0001",
      private_key: privatePem,
    }),
    "utf8",
  );
  return devicePath;
}

function aikeyhubVisionEnv(devicePath: string, overrides: Record<string, string> = {}) {
  return {
    AI_MODE: "real",
    VISION_PROVIDER: "aikeyhub",
    VISION_MODEL: "qwen3-vl-plus",
    VISION_VERIFY: "1",
    AIKEYHUB_DEVICE_FILE: devicePath,
    AIKEYHUB_LOCAL_URL: "http://127.0.0.1:9410",
    ...overrides,
  } as Record<string, string>;
}

function chatResponse(content: string) {
  return new Response(
    JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }),
    { status: 200 },
  );
}

async function tinyPng(width = 8, height = 8): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
}

afterEach(() => {
  clearAiKeyHubDeviceCache();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("AIKeyHub vision routing", () => {
  it("uses VISION_MODEL with aikeyhub when VISION_PROVIDER is overridden", async () => {
    const devicePath = createTestDeviceFile();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      chatResponse(JSON.stringify({ relevance: "RELEVANT", observed_objects: ["碗", "食物"], reason: "碗里有食物" })),
    );
    const image = await tinyPng();
    const result = await inspectEvidenceImage({
      evidenceId: "ev-1",
      role: "AFTER",
      subject: "盛好食物的食碗",
      image,
      env: aikeyhubVisionEnv(devicePath),
      // Inject the real signed transport fetch (component routes through it).
      adapter: createLlmAdapter({
        env: aikeyhubVisionEnv(devicePath),
        purpose: "vision",
        fetch: fetcher,
      }),
    });

    expect(result.mode).toBe("model");
    expect(result.relevance).toBe("RELEVANT");
    expect(result.modelVersion).toBe("qwen3-vl-plus");
    expect(fetcher).toHaveBeenCalledTimes(1);

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:9410/v1/chat/completions");
    const body = JSON.parse(String(init?.body)) as { model: string; messages: Array<{ content: unknown }> };
    expect(body.model).toBe("qwen3-vl-plus");

    // Only the signed gateway carries the image parts.
    const imageParts = (body.messages as Array<{ content: unknown }>).flatMap((m) =>
      Array.isArray(m.content) ? (m.content as Array<{ type: string; image_url?: { url: string } }>) : [],
    ).filter((p) => p.type === "image_url");
    expect(imageParts).toHaveLength(1);
    expect(imageParts[0].image_url?.url).toMatch(/^data:image\//);
  });

  it("falls back to aikeyhub settings.model when VISION_MODEL is absent", async () => {
    const devicePath = createTestDeviceFile();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      chatResponse(JSON.stringify({ relevance: "IRRELEVANT", observed_objects: [], reason: "看不到食物" })),
    );
    const adapter = createLlmAdapter({
      env: aikeyhubVisionEnv(devicePath, { VISION_MODEL: "" }),
      purpose: "vision",
      fetch: fetcher,
    });
    expect(adapter.provider).toBe("aikeyhub");
    // Must not leak the old purposes.vision qwen model.
    expect(adapter.model).toBe("deepseek-flash");
    expect(adapter.supportsImages).toBe(true);

    const result = await inspectEvidenceImage({
      evidenceId: "ev-2",
      role: "FEED",
      subject: "盛有猫粮的碗",
      image: await tinyPng(),
      env: aikeyhubVisionEnv(devicePath, { VISION_MODEL: "" }),
      adapter,
    });
    expect(result.mode).toBe("model");
    expect(result.modelVersion).toBe("deepseek-flash");
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body)) as { model: string };
    expect(body.model).toBe("deepseek-flash");
  });

  it("returns unavailable when image decode fails, never throws", async () => {
    const devicePath = createTestDeviceFile();
    const fetcher = vi.fn<typeof fetch>();
    const bogus = Buffer.alloc(120000, 0x5a);
    expect(bogus.toString("base64").length).toBeGreaterThan(HUB_INPUT_BUDGET_CHARS);

    const result = await inspectEvidenceImage({
      evidenceId: "ev-3",
      role: "BEFORE",
      subject: "盛好食物的食碗",
      image: bogus,
      env: aikeyhubVisionEnv(devicePath),
      adapter: createLlmAdapter({
        env: aikeyhubVisionEnv(devicePath),
        purpose: "vision",
        fetch: fetcher,
      }),
    });
    expect(result.mode).toBe("unavailable");
    expect(result.relevance).toBe("UNKNOWN");
    expect(result.fallbackReason).toBe("IMAGE_DECODE_FAILED");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("compresses oversized compare images together without mutating inputs or exceeding budget", async () => {
    const devicePath = createTestDeviceFile();
    let sentBody = "";
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      sentBody = String(init?.body ?? "");
      return chatResponse(
        JSON.stringify({ same_subject: "YES", change: "AS_EXPECTED", reason: "毛更蓬松" }),
      );
    });

    // Deterministic high-entropy pixels produce a real oversized PNG, not a solid-color fallback.
    let seed = 987654321;
    const pixels = Buffer.alloc(640 * 640 * 3);
    for (let i = 0; i < pixels.length; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      pixels[i] = seed & 255;
    }
    const before = await sharp(pixels, { raw: { width: 640, height: 640, channels: 3 } }).png().toBuffer();
    expect(before.toString("base64").length).toBeGreaterThan(HUB_INPUT_BUDGET_CHARS);
    const after = await sharp({ create: { width: 1400, height: 1400, channels: 3, background: { r: 5, g: 5, b: 5 } } })
      .png()
      .toBuffer();

    const beforeCopy = Buffer.from(before);
    const afterCopy = Buffer.from(after);

    const result = await compareBeforeAfterImages({
      checkId: "PC-1",
      expectation: "CLEANER",
      subject: "金毛犬",
      before,
      after,
      mimeType: "image/png",
      env: aikeyhubVisionEnv(devicePath),
      adapter: createLlmAdapter({
        env: aikeyhubVisionEnv(devicePath),
        purpose: "vision",
        fetch: fetcher,
      }),
    });

    expect(result.mode).toBe("model");
    expect(result.change).toBe("AS_EXPECTED");
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Input buffers are preserved (no in-place mutation).
    expect(before.equals(beforeCopy)).toBe(true);
    expect(after.equals(afterCopy)).toBe(true);

    const body = JSON.parse(sentBody) as { messages: Array<{ content: unknown }> };
    const urls = (body.messages as Array<{ content: unknown }>)
      .flatMap((m) => (Array.isArray(m.content) ? (m.content as Array<{ type: string; image_url?: { url: string } }>) : []))
      .filter((p) => p.type === "image_url")
      .map((p) => p.image_url?.url ?? "");
    expect(urls).toHaveLength(2);
    const payloadChars = urls.reduce((sum, u) => {
      const idx = u.indexOf(",");
      return sum + (idx >= 0 ? u.length - idx - 1 : 0);
    }, 0);
    expect(payloadChars).toBeLessThanOrEqual(HUB_INPUT_BUDGET_CHARS);
  });
});