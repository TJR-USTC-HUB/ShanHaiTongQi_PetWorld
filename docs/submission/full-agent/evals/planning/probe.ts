/**
 * 规划能力探针：对运行中的服务器，用全新账号逐条发送一句话，打印回复、追问、宠物草稿和需求草稿。
 *   pnpm exec tsx evals/planning/probe.ts [--base=http://127.0.0.1:3000] "一句话" "另一句话" …
 * 不带句子时跑内置的边界用例。不读取任何密钥；只用站内登录（手机号 + 演示验证码）。
 */
const BASE = process.argv.find((item) => item.startsWith("--base="))?.slice(7) ?? "http://127.0.0.1:3000";
const CASES = process.argv.slice(2).filter((item) => !item.startsWith("--"));
const DEFAULTS = [
  "我要喂我的小浣熊小浣熊，明天中午12点，服务1小时，预算80元",
  "我有一个叫鹦鹉的斗鱼，明天上午9点帮我喂一下，预算50元",
  "我要喂我的狗巧克力，明天中午12点，服务1小时，预算80元",
  "我要喂我的老鼠老鼠药，明天中午12点，服务1小时，预算80元",
];
async function main() {
  const phone = `133${String(Date.now()).slice(-8)}`;
  const login = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone, code: "246810" }) });
  const cookie = (login.headers.getSetCookie?.() ?? []).map((item) => item.split(";")[0]).join("; ");
  if (!login.ok || !cookie) throw new Error(`登录失败：${login.status}`);
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(`${BASE}${url}`, { method, headers: { "content-type": "application/json", cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text(); let json: { data?: unknown } | string; try { json = JSON.parse(text); } catch { json = text; }
    if (!response.ok) throw new Error(`${method} ${url} → ${response.status} ${text.slice(0, 300)}`);
    return (typeof json === "string" ? json : json.data ?? json) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  for (const [index, message] of (CASES.length ? CASES : DEFAULTS).entries()) {
    const started = Date.now();
    const { conversation } = await call("POST", "/api/conversations", { fresh: true });
    const { response } = await call("POST", `/api/conversations/${conversation.conversationId}/messages`, { messageId: `probe-${Date.now()}-${index}`, message });
    console.log(`\n【${index + 1}】${message}  （${((Date.now() - started) / 1000).toFixed(1)}s，提取=${response.mode}${response.fallbackReason ? `/${response.fallbackReason}` : ""}，回复=${response.replyMode}）`);
    console.log(`  回复：${response.text}`);
    if (response.question) console.log(`  追问：${response.question}`);
    if (response.warning) console.log(`  提醒：${JSON.stringify(response.warning)}`);
    if (response.clarify) console.log(`  澄清：${JSON.stringify(response.clarify)}`);
    for (const card of response.cards ?? []) {
      if (card.kind === "PET_PROFILE_CONFIRM") console.log(`  宠物草稿：${JSON.stringify(card.data.fields)}`);
      else if (card.kind === "REQUEST_CONFIRM") console.log(`  需求草稿：类型=${card.data.known.serviceType} 缺=${JSON.stringify(card.data.missingRequired)}`);
      else console.log(`  卡片：${card.kind}`);
    }
    if (response.quickReplies) console.log(`  快捷选项：${response.quickReplies.target} → ${response.quickReplies.items.map((item: { label: string }) => item.label).join(" / ")}`);
    if (response.unsupportedService) console.log("  （判为范围外）");
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
