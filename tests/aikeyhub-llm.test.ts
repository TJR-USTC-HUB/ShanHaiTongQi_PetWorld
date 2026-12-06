import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearAiKeyHubDeviceCache } from "../src/server/ai/aikeyhub";
import { createLlmAdapter } from "../src/server/ai/llm";

const tempDirs: string[] = [];

function createTestDeviceFile(overrides?: Partial<{ hub_url: string; project_id: string; device_id: string }>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "shtq-aikeyhub-test-"));
  tempDirs.push(dir);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const devicePath = path.join(dir, "device.json");
  const payload = {
    version: 1,
    hub_url: overrides?.hub_url ?? "https://ai.example.test",
    project_id: overrides?.project_id ?? "shanhai-tongqi",
    device_id: overrides?.device_id ?? "dev-1111-2222-3333",
    private_key: privatePem,
  };
  writeFileSync(devicePath, JSON.stringify(payload), "utf8");
  return { devicePath, publicKey, payload };
}

afterEach(() => {
  clearAiKeyHubDeviceCache();
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("AIKeyHub Ed25519 LLM adapter", () => {
  it("falls back to fake when device file is missing or AI_MODE=fake", () => {
    const missing = createLlmAdapter({ env: { LLM_PROVIDER: "aikeyhub" } });
    expect(missing.mode).toBe("fake");
    expect(missing.fallbackReason).toBe("MISSING_API_KEY");

    const { devicePath } = createTestDeviceFile();
    const forcedFake = createLlmAdapter({
      env: { AI_MODE: "fake", LLM_PROVIDER: "aikeyhub", AIKEYHUB_DEVICE_FILE: devicePath },
    });
    expect(forcedFake.mode).toBe("fake");
    expect(forcedFake.fallbackReason).toBe("AI_MODE_FAKE");
  });

  it("signs EdDSA JWT bound to body SHA-256 and Idempotency-Key and completes requests", async () => {
    const { devicePath, publicKey, payload } = createTestDeviceFile();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 4 },
        }),
        { status: 200 },
      ),
    );
    const fixedNow = 1_795_931_500_000;
    const adapter = createLlmAdapter({
      env: {
        AI_MODE: "real",
        LLM_PROVIDER: "aikeyhub",
        AIKEYHUB_DEVICE_FILE: devicePath,
        AIKEYHUB_LOCAL_URL: "http://127.0.0.1:9410",
      },
      fetch: fetcher,
      now: () => fixedNow,
    });

    const result = await adapter.complete({
      messages: [{ role: "user", content: "你好" }],
    });

    expect(result).toMatchObject({ mode: "real", provider: "aikeyhub", model: "deepseek-flash", content: "OK" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:9410/v1/chat/completions");

    const headers = init?.headers as Record<string, string>;
    expect(headers.host).toBe("ai.example.test");
    expect(headers["idempotency-key"]).toMatch(/^shtq-[0-9a-f]{32}$/);
    expect(headers.authorization).toMatch(/^Bearer /);

    const token = headers.authorization.slice(7);
    const [rawHeader, rawClaims, rawSig] = token.split(".");
    const verified = verify(null, Buffer.from(`${rawHeader}.${rawClaims}`, "utf8"), publicKey, Buffer.from(rawSig, "base64url"));
    expect(verified).toBe(true);

    const jwtHeader = JSON.parse(Buffer.from(rawHeader, "base64url").toString("utf8"));
    const jwtClaims = JSON.parse(Buffer.from(rawClaims, "base64url").toString("utf8"));
    const expectedBodyHash = createHash("sha256").update(Buffer.from(String(init?.body), "utf8")).digest("hex");

    expect(jwtHeader).toEqual({ alg: "EdDSA", typ: "JWT", kid: payload.device_id });
    expect(jwtClaims).toMatchObject({
      iss: payload.device_id,
      sub: payload.device_id,
      aud: "https://ai.example.test",
      project_id: "shanhai-tongqi",
      htm: "POST",
      htu: "/v1/chat/completions",
      body_sha256: expectedBodyHash,
      rid: headers["idempotency-key"],
    });
    expect(jwtClaims.exp - jwtClaims.iat).toBe(30);
    expect(JSON.stringify(adapter)).not.toContain("BEGIN PRIVATE KEY");
  });

  it("delivers custom Host header over local loopback HTTP when using real transport", async () => {
    const { devicePath } = createTestDeviceFile({ hub_url: "https://ai.example.test" });
    let receivedHost = "";
    let receivedIdempotencyKey = "";
    let receivedAuth = "";

    const server = http.createServer((req, res) => {
      receivedHost = String(req.headers.host ?? "");
      receivedIdempotencyKey = String(req.headers["idempotency-key"] ?? "");
      receivedAuth = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "LOOPBACK_OK" }, finish_reason: "stop" }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const adapter = createLlmAdapter({
        env: {
          AI_MODE: "real",
          LLM_PROVIDER: "aikeyhub",
          AIKEYHUB_DEVICE_FILE: devicePath,
          AIKEYHUB_LOCAL_URL: `http://127.0.0.1:${port}`,
        },
      });
      const result = await adapter.complete({ messages: [{ role: "user", content: "ping" }] });
      expect(result.content).toBe("LOOPBACK_OK");
      expect(receivedHost).toBe("ai.example.test");
      expect(receivedIdempotencyKey).toMatch(/^shtq-/);
      expect(receivedAuth).toMatch(/^Bearer /);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
