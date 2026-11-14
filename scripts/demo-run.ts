import "dotenv/config";

const baseUrl = process.env.APP_URL ?? "http://localhost:3000";
class HttpClient {
  private cookie = "";
  constructor(private readonly name: string) {}
  async request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.cookie) headers.set("cookie", this.cookie);
    const response = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const setCookie = "getSetCookie" in response.headers && typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
    if (setCookie.length) this.cookie = setCookie.map((item) => item.split(";", 1)[0]).join("; ");
    return response;
  }
  async json<T>(path: string, init: RequestInit = {}) {
    const response = await this.request(path, init);
    const body = await response.json() as { data?: T; error?: { message?: string } };
    if (!response.ok) throw new Error(`${this.name} ${init.method ?? "GET"} ${path} ${response.status}: ${body.error?.message ?? "请求失败"}`);
    return body.data as T;
  }
  async login(demoKey: string) { await this.json("/api/auth/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ demoKey }) }); }
}
function point() { return { latitude: 39.983, longitude: 116.307, accuracyM: 12 }; }
function photo() { return Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"); }
async function checkpoint(label: string, value: unknown) { console.log(`[demo] ${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`); }
async function main() {
  const admin = new HttpClient("admin"); await admin.login("ADMIN"); await admin.json("/api/demo/reset", { method: "POST" }); await checkpoint("reset", "ok");
  const owner = new HttpClient("owner"); const sitter = new HttpClient("sitter"); await owner.login("A"); await sitter.login("C");
  const pet = await owner.json<{ pet: { id: string; name: string } }>("/api/pets", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "团子-演示", species: "猫", profile: { personality: "怕生", diet: "每次40g", feeding: { amountG: 40, foodBrand: "示例猫粮" }, careNotes: "保持安静" } }) }); await checkpoint("建档", pet.pet.id);
  const conversation = await owner.json<{ conversation: { conversationId: string } }>("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await owner.json(`/api/conversations/${conversation.conversation.conversationId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId: `demo-${Date.now()}`, message: `给${pet.pet.name}安排猫咪上门照护，2030-01-02 09:00到10:00，海淀区，预算45元。` }) }); await checkpoint("发需求", conversation.conversation.conversationId);
  const order = await owner.json<{ order: { id: string } }>("/api/orders/from-conversation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId: conversation.conversation.conversationId, petId: pet.pet.id }) }); await checkpoint("建单", order.order.id);
  const draft = await owner.json<{ contract: { id: string; version: number } }>(`/api/orders/${order.order.id}/contract`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "draft" }) }); await checkpoint("协议草案", draft.contract);
  await owner.json(`/api/orders/${order.order.id}/contract`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "approve", contractId: draft.contract.id }) });
  const candidates = await owner.json<{ candidates: Array<{ providerId: string; quoteCents: number }> }>(`/api/orders/${order.order.id}/candidates`); if (!candidates.candidates.length) throw new Error("没有候选服务方"); await checkpoint("候选与报价", candidates.candidates[0]);
  await owner.json(`/api/orders/${order.order.id}/select-provider`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: candidates.candidates[0].providerId }) }); await checkpoint("选择服务方", candidates.candidates[0].providerId);
  const accepted = await sitter.json<{ visit: { id: string }; tasks: Array<{ id: string; code: string }> }>(`/api/orders/${order.order.id}/provider-accept`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); await checkpoint("接单并生成任务", accepted.tasks.map((task) => task.code));
  await sitter.json(`/api/visits/${accepted.visit.id}/depart`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(point()) });
  await sitter.json(`/api/visits/${accepted.visit.id}/check-in`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(point()) }); await checkpoint("出发与签到", accepted.visit.id);
  const task = (code: string) => { const found = accepted.tasks.find((item) => item.code === code); if (!found) throw new Error(`缺少任务 ${code}`); return found; };
  async function capture(code: string, role: "BEFORE" | "AFTER" | "SINGLE") { const current = task(code); const token = await sitter.json<{ token: string }>(`/api/tasks/${current.id}/capture-token`, { method: "POST" }); const form = new FormData(); form.set("file", new Blob([photo()], { type: "image/png" }), `${code.toLowerCase()}-${role.toLowerCase()}.png`); form.set("evidenceRole", role); form.set("captureToken", token.token); form.set("idempotencyKey", `demo-${code}-${role}`); return sitter.json(`/api/tasks/${current.id}/evidences`, { method: "POST", body: form }); }
  await capture("FEED", "SINGLE"); await sitter.json(`/api/tasks/${task("FEED").id}/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ amountG: 40, idempotencyKey: "demo-feed-data" }) }); await checkpoint("喂食", "照片 + 40g");
  await capture("WATER", "BEFORE"); await sitter.json(`/api/tasks/${task("WATER").id}/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: "demo-water-before" }) }); const issues = await owner.json<{ notifications: Array<{ issueId?: string; message: string }> }>("/api/notifications"); if (!issues.notifications.length) throw new Error("换水缺图未产生通知"); await checkpoint("换水缺后图", issues.notifications[0]);
  await capture("WATER", "AFTER"); await checkpoint("补交后图", "issue rechecked by deterministic rules");
  await capture("LITTER", "BEFORE"); await capture("LITTER", "AFTER"); await sitter.json(`/api/tasks/${task("LITTER").id}/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idempotencyKey: "demo-litter" }) });
  await sitter.json(`/api/tasks/${task("OBSERVE").id}/submission`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ observation: "猫咪安静观察，未强行打扰。", idempotencyKey: "demo-observe" }) });
  await sitter.json(`/api/visits/${accepted.visit.id}/check-out`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(point()) }); const report = await owner.json<{ report: { id: string } }>(`/api/orders/${order.order.id}/reports/latest`); await checkpoint("签退与报告", report.report.id);
  await owner.json(`/api/reports/${report.report.id}/accept`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); await owner.json(`/api/orders/${order.order.id}/rating`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "service", score: 5 }) });
  const final = await owner.json<{ order: { status: string }; }>(`/api/orders/${order.order.id}`); const billing = await owner.json<{ entries: Array<{ feeType: string; state: string }> }>(`/api/orders/${order.order.id}/billing`); await checkpoint("验收、评分、计费", { status: final.order.status, billing: billing.entries });
  if (final.order.status !== "COMPLETED" || !billing.entries.length) throw new Error("演示链未完成"); console.log("[demo] PASS");
}
main().catch((error) => { console.error(`[demo] FAIL: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
