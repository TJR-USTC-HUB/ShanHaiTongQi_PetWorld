import { afterEach, describe, expect, it, vi } from "vitest";
import { handleError } from "@/app/api/_utils";

afterEach(() => vi.restoreAllMocks());

async function requestJsonError(body: string) {
  try { await new Request("http://test.local/api", { method: "POST", body }).json(); }
  catch (error) { return error; }
  throw new Error("Test request should contain invalid JSON");
}

describe("API JSON 错误分类", () => {
  it("空 JSON 返回固定 400，且不当作服务故障输出日志", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = handleError(await requestJsonError(""));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { code: "INVALID_INPUT", message: "请求内容不是有效的 JSON，请重新提交" } });
    expect(logged).not.toHaveBeenCalled();
  });

  it("不回显运行时在解析错误中带入的合成请求片段", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const marker = "synthetic-private-request-marker";
    const response = handleError(await requestJsonError(marker));
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toContain(marker);
    expect(body).not.toContain("Unexpected token");
    expect(logged).not.toHaveBeenCalled();
  });

  it("普通程序 SyntaxError 仍作为内部错误，不被误吞为参数错误", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new SyntaxError("Unexpected identifier in application code");
    const response = handleError(error);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "INTERNAL_ERROR", message: "服务暂时不可用" } });
    expect(logged).toHaveBeenCalledWith(error);
  });
});
