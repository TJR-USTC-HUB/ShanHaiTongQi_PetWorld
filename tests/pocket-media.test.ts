import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePetPortrait, mediaCapabilities, readPetMotion, submitPetMotion } from "@/server/pocket/media";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=", "base64");
const mp4 = Buffer.from("00000018667479706d703432000000006d70343269736f6d", "hex");
const source = { source: png, mimeType: "image/png", prompt: "宠物", style: "POCKET" } as const;

describe("pocket media provider", () => {
  beforeEach(() => {
    for (const key of ["POCKET_MEDIA_BASE_URL", "POCKET_IMAGE_MODEL", "POCKET_VIDEO_MODEL", "POCKET_MEDIA_DOWNLOAD_HOSTS", "OPENDEV_API_KEY"]) {
      vi.stubEnv(key, "");
    }
    vi.stubEnv("CREDIT_MEDIA_API_KEY", "mock-credential");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("reports unavailable and makes no requests without a credential", async () => {
    vi.stubEnv("CREDIT_MEDIA_API_KEY", "");
    const fetcher = vi.fn<typeof fetch>();
    expect(mediaCapabilities()).toEqual({ image: false, video: false });
    await expect(generatePetPortrait({ ...source, fetcher })).rejects.toMatchObject({ code: "MEDIA_NOT_CONFIGURED", httpStatus: 503 });
    await expect(submitPetMotion({ ...source, fetcher })).rejects.toMatchObject({ httpStatus: 503 });
    await expect(readPetMotion("test-task", fetcher)).rejects.toMatchObject({ httpStatus: 503 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses the configured API and OpenDev fallback credential, preferring image bytes from base64", async () => {
    vi.stubEnv("CREDIT_MEDIA_API_KEY", "");
    vi.stubEnv("OPENDEV_API_KEY", "mock-fallback");
    vi.stubEnv("POCKET_MEDIA_BASE_URL", "https://api.media.example/proxy/v1/");
    vi.stubEnv("POCKET_IMAGE_MODEL", "explicit-image");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      data: [{ b64_json: png.toString("base64"), url: "https://unlisted.example/image.png" }],
    }));

    expect(mediaCapabilities()).toEqual({ image: true, video: true });
    await expect(generatePetPortrait({ ...source, fetcher })).resolves.toEqual({
      image: png, mimeType: "image/png", provider: "credit-media", model: "explicit-image",
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://api.media.example/proxy/v1/images/generations");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer mock-fallback");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.body).not.toContain("mock-fallback");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "explicit-image",
      image: [`data:image/png;base64,${png.toString("base64")}`],
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://unlisted.example/image.png",
    "https://localhost/image.png",
    "https://foo.localhost/image.png",
    "https://127.0.0.1/image.png",
    "https://[::1]/image.png",
    "http://cdn.media.example/image.png",
    "https://user:password@cdn.media.example/image.png",
  ])("blocks unsafe download URLs (%s)", async (url) => {
    vi.stubEnv("POCKET_MEDIA_DOWNLOAD_HOSTS", "cdn.media.example, localhost, foo.localhost, 127.0.0.1, [::1]");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ url }] }));
    await expect(generatePetPortrait({ ...source, fetcher })).rejects.toMatchObject({ code: "MEDIA_DOWNLOAD_HOST_BLOCKED" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("downloads from a configured host without forwarding credentials", async () => {
    vi.stubEnv("POCKET_MEDIA_DOWNLOAD_HOSTS", "cdn.media.example");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ url: "https://cdn.media.example/portrait.png?signature=mock" }] }))
      .mockResolvedValueOnce(new Response(png, { headers: { "content-type": "image/png" } }));
    await expect(generatePetPortrait({ ...source, fetcher })).resolves.toMatchObject({ image: png });
    const [url, init] = fetcher.mock.calls[1];
    expect(String(url)).toBe("https://cdn.media.example/portrait.png?signature=mock");
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
    expect(init?.redirect).toBe("error");
  });

  it("submits video once and resumes the encoded task ID until the content endpoint is ready", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ task_id: "task/1?#", status: "queued" }))
      .mockResolvedValueOnce(Response.json({ status: "in_progress" }))
      .mockResolvedValueOnce(Response.json({ status: "completed" }))
      .mockResolvedValueOnce(new Response(mp4, { headers: { "content-type": "video/mp4" } }));

    const task = await submitPetMotion({ ...source, fetcher });
    expect(task).toEqual({ vendorTaskId: "task/1?#", provider: "credit-media", model: "omni-fast" });
    await expect(readPetMotion(task.vendorTaskId, fetcher)).resolves.toEqual({ status: "RUNNING" });
    await expect(readPetMotion(task.vendorTaskId, fetcher)).resolves.toEqual({ status: "SUCCEEDED", video: mp4 });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method ?? "GET"])).toEqual([
      ["https://api.openai-next.com/v1/videos", "POST"],
      ["https://api.openai-next.com/v1/videos/task%2F1%3F%23", "GET"],
      ["https://api.openai-next.com/v1/videos/task%2F1%3F%23", "GET"],
      ["https://api.openai-next.com/v1/videos/task%2F1%3F%23/content", "GET"],
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      model: "omni-fast", prompt: source.prompt, image_url: `data:image/png;base64,${png.toString("base64")}`,
    });
    expect(new Headers(fetcher.mock.calls[3][1]?.headers).get("authorization")).toBe("Bearer mock-credential");
  });

  it("downloads completed videos from the API host and rejects non-MP4 bytes", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ status: "succeeded", video_url: "https://api.openai-next.com/result.mp4" }))
      .mockResolvedValueOnce(new Response(png, { headers: { "content-type": "video/mp4" } }));
    await expect(readPetMotion("task", fetcher)).rejects.toMatchObject({ code: "MEDIA_INVALID_VIDEO" });
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).has("authorization")).toBe(false);
  });

  it("rejects image responses over 20 MB", async () => {
    const response = new Response(png, { headers: { "content-length": String(20 * 1024 * 1024 + 1) } });
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ url: "https://api.openai-next.com/result.png" }] }))
      .mockResolvedValueOnce(response);
    await expect(generatePetPortrait({ ...source, fetcher })).rejects.toMatchObject({ code: "MEDIA_RESULT_TOO_LARGE" });
  });

  it("keeps upstream bodies and transport details out of errors", async () => {
    const sensitive = "mock-credential and upstream diagnostics";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: sensitive }, { status: 503 }))
      .mockRejectedValueOnce(new Error(sensitive))
      .mockResolvedValueOnce(Response.json({ status: "failed", error: sensitive }));

    for (const makeRequest of [
      () => submitPetMotion({ ...source, fetcher }),
      () => generatePetPortrait({ ...source, fetcher }),
    ]) {
      await expect(makeRequest()).rejects.toMatchObject({
        code: "MEDIA_UPSTREAM_ERROR", message: "媒体生成服务暂时无法返回有效结果", httpStatus: 502, details: undefined,
      });
    }
    await expect(readPetMotion("failed-task", fetcher)).resolves.toEqual({ status: "FAILED", errorCode: "MEDIA_GENERATION_FAILED" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
