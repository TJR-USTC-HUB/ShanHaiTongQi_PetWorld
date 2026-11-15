"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button, Card, ErrorState, LoadingState } from "@/components/ui";
import { orderStatusLabels } from "@/lib/status-labels";

type CardData = { id: string; kind: string; mode: "fake" | "real"; requiresConfirmation: boolean; data: Record<string, unknown> };
type StreamEvent =
  | { type: "status"; message: string }
  | { type: "text"; delta: string }
  | { type: "card"; card: CardData }
  | { type: "done"; response: { text: string; cards: CardData[] } }
  | { type: "error"; code: string };
type Message = { id: string; role: string; text: string; card?: unknown | null; createdAt: string };
type OrderView = {
  id: string;
  status: string;
  source: string;
  viewerRole: "owner" | "provider";
  priceCents: number | null;
  providerId: string | null;
  contracts: Array<{ id: string; version: number; approvalStatus: string; content: { tasks?: Array<{ code: string; title: string; instruction?: string; sources?: Array<{ kind?: string; field?: string; text?: string }>; checks?: Array<{ capability?: string; explanation?: string }> }> } }>;
  visitsV13: Array<{ id: string; tasks: Array<{ id: string; title: string; status: string }> }>;
  eventsV13: Array<{ id: string; eventType: string; createdAt: string }>;
  reportsV13: Array<{ id: string; status: string }>;
  agentSessions: Array<{ id: string }>;
};
type PendingInteraction = { id: string; toolName: string; stage: string; input: Record<string, unknown>; expiresAt: string; result?: Record<string, unknown> };
const requestFieldLabels: Record<string, string> = { serviceType: "服务类型", petId: "宠物", preferredStart: "开始时间", preferredEnd: "结束时间", district: "服务区域", serviceAddressRef: "服务地点", foodLocationRef: "猫粮位置", durationMinutes: "服务时长", budgetCents: "预算", feedingAmountG: "喂食量", specialRequirements: "特别要求" };
const missingFieldLabels: Record<string, string> = { serviceAddressRef: "服务地点", preferredStart: "服务时间", budgetCents: "预算", petId: "照护宠物", durationMinutes: "服务时长", foodLocationRef: "猫粮位置", serviceType: "服务类型" };
const petFieldLabels: Record<string, string> = { name: "名字", species: "物种", color: "花色", birthApprox: "年龄", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康情况", careNotes: "照护备注" };
function missingFields(data: Record<string, unknown>): string[] {
  return Array.isArray(data.missingRequired) ? data.missingRequired.filter((value): value is string => typeof value === "string") : [];
}
function nextQuestion(data: Record<string, unknown>): string | undefined {
  return Array.isArray(data.ownerQuestions) && typeof data.ownerQuestions[0] === "string" ? data.ownerQuestions[0] : undefined;
}
function fields(data: Record<string, unknown>) {
  const format = (key: string, value: unknown) => {
    if (key === "serviceType" && value === "CAT_HOME_VISIT") return "猫咪上门基础照护";
    if (key === "petId") return "已选择一只宠物";
    if (key === "budgetCents" && typeof value === "number") return `¥${(value / 100).toFixed(2)}`;
    if (key === "durationMinutes" && typeof value === "number") return `${value} 分钟`;
    if (key === "fields" && value && typeof value === "object" && !Array.isArray(value)) return Object.entries(value as Record<string, unknown>).map(([field, fieldValue]) => `${petFieldLabels[field] ?? field}：${String(fieldValue)}`).join("；");
    return Array.isArray(value) ? value.join("、") : String(value);
  };
  const known = data.known && typeof data.known === "object" && !Array.isArray(data.known) ? data.known as Record<string, unknown> : {};
  const knownLines = Object.entries(known).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => `${requestFieldLabels[key] ?? key}：${format(key, value)}`);
  const otherLines = Object.entries(data).filter(([key, value]) => !["known", "sourceSpans", "missingFields", "missingRequired", "ownerQuestions", "draftId", "revision", "requestId", "mode", "requiresConfirmation", "kind", "unsupportedService"].includes(key) && value !== undefined && value !== null).map(([key, value]) => `${key}：${format(key, value)}`);
  return [...knownLines, ...otherLines];
}
function historyCards(history: Message[], petDrafts: Array<{ draftId: string; confirmedPetId?: string }>, orderId?: string | null): CardData[] {
  const confirmed = new Set(petDrafts.filter((draft) => draft.confirmedPetId).map((draft) => draft.draftId));
  const seen = new Set<string>();
  const result: CardData[] = [];
  for (const message of history) {
    if (!Array.isArray(message.card)) continue;
    for (const candidate of message.card) {
      if (!candidate || typeof candidate !== "object") continue;
      const card = candidate as CardData;
      if (typeof card.id !== "string" || typeof card.kind !== "string" || seen.has(card.id)) continue;
      if (card.kind === "PET_PROFILE_CONFIRM" && confirmed.has(String(card.data?.draftId))) continue;
      if (card.kind === "REQUEST_CONFIRM" && orderId) continue;
      seen.add(card.id);
      result.push(card);
    }
  }
  return result;
}

function streamEvents(buffer: string): { events: StreamEvent[]; remainder: string } {
  const records = buffer.split("\n\n");
  const remainder = records.pop() ?? "";
  const events = records.flatMap((record) => {
    const line = record.split("\n").find((item) => item.startsWith("data: "));
    if (!line) return [];
    try { return [JSON.parse(line.slice(6)) as StreamEvent]; } catch { return []; }
  });
  return { events, remainder };
}

const districtPresets = [{ district: "海淀区", latitude: 39.983, longitude: 116.307 }, { district: "朝阳区", latitude: 39.93, longitude: 116.45 }];
function nearestDistrict(latitude: number, longitude: number) {
  return districtPresets.reduce((nearest, candidate) => {
    const distance = (candidate.latitude - latitude) ** 2 + (candidate.longitude - longitude) ** 2;
    return distance < nearest.distance ? { district: candidate.district, distance } : nearest;
  }, { district: districtPresets[0].district, distance: Number.POSITIVE_INFINITY }).district;
}

function LocationInteractionCard({ interaction, busy, onSave, onBrowser, onRespond }: { interaction: PendingInteraction; busy: boolean; onSave: (interaction: PendingInteraction, district: string, method: "saved" | "preset" | "browser" | "manual") => Promise<void>; onBrowser: (interaction: PendingInteraction) => void; onRespond: (interaction: PendingInteraction, action: "accept" | "decline" | "cancel", result?: Record<string, unknown>) => Promise<void> }) {
  const [manual, setManual] = useState(false);
  const [district, setDistrict] = useState("海淀区");
  return <div className="conversation-message assistant conversation-action-message"><div className="conversation-message-content"><strong>确认服务地点</strong><p className="muted">只记录区级地点用于匹配，原始坐标不会显示或写入日志。</p><div className="location-options"><Button variant="secondary" onClick={() => void onSave(interaction, district, "saved")} disabled={busy}>使用已保存地址 · {district}</Button><Button variant="secondary" onClick={() => void onBrowser(interaction)} disabled={busy}>使用浏览器定位</Button><Button variant="ghost" onClick={() => setManual(true)} disabled={busy}>拒绝定位，手动确认</Button></div>{manual && <div className="location-manual"><label className="form-label">选择区级预置区域<select className="ui-input" value={district} onChange={(event) => setDistrict(event.target.value)}><option value="海淀区">海淀区</option><option value="朝阳区">朝阳区</option></select></label><Button onClick={() => void onSave(interaction, district, "manual")} disabled={busy}>确认这个区域</Button></div>}<Button variant="ghost" onClick={() => void onRespond(interaction, "decline", { source: "location-card", reason: "暂不确认地点" })} disabled={busy}>暂不确认</Button></div></div>;
}

function ConversationLocationPicker({ busy, onSave, onBrowser }: { busy: boolean; onSave: (district: string, method: "saved" | "browser" | "manual") => Promise<void>; onBrowser: () => void }) {
  const [manual, setManual] = useState(false);
  const [district, setDistrict] = useState("海淀区");
  return <div className="location-options" data-testid="conversation-location-picker">
    <Button variant="secondary" onClick={() => void onSave(district, "saved")} disabled={busy}>使用已保存地址 · {district}</Button>
    <Button variant="secondary" onClick={onBrowser} disabled={busy}>使用浏览器定位</Button>
    <Button variant="ghost" onClick={() => setManual(true)} disabled={busy}>拒绝定位，手动确认</Button>
    {manual && <div className="location-manual"><label className="form-label">选择区级预置区域<select className="ui-input" value={district} onChange={(event) => setDistrict(event.target.value)}><option value="海淀区">海淀区</option><option value="朝阳区">朝阳区</option></select></label><Button onClick={() => void onSave(district, "manual")} disabled={busy}>确认这个区域</Button></div>}
  </div>;
}

export function ConversationPanel() {
  const [conversationId, setConversationId] = useState<string>();
  const [orderId, setOrderId] = useState<string>();
  const [order, setOrder] = useState<OrderView>();
  const [interactions, setInteractions] = useState<PendingInteraction[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cards, setCards] = useState<CardData[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [progressSteps, setProgressSteps] = useState<string[]>([]);
  const [progressActive, setProgressActive] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [orderError, setOrderError] = useState("");
  const openingRef = useRef<Promise<{ conversation: { conversationId: string; orderId?: string | null; petDrafts?: Array<{ draftId: string; confirmedPetId?: string }> }; history: Array<{ id: string; role: string; text: string; card?: unknown | null; createdAt: string | Date }> }> | null>(null);
  const loadOrder = async (id: string) => {
    const response = await fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message ?? "订单状态暂时打不开");
    setOrder(body.data.order as OrderView);
  };
  const loadInteractions = async (id: string) => {
    const response = await fetch(`/api/agent/interactions?orderId=${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!response.ok) return;
    const body = await response.json();
    setInteractions((body.data.interactions ?? []) as PendingInteraction[]);
  };
  useEffect(() => {
    let cancelled = false;
    const openConversation = () => openingRef.current ?? (openingRef.current = (async () => {
      const query = typeof window === "undefined" ? null : new URLSearchParams(window.location.search);
      const historicalId = query?.get("conversationId");
      const orderIdFromQuery = query?.get("orderId");
      const response = historicalId
        ? await fetch(`/api/conversations/${encodeURIComponent(historicalId)}`, { cache: "no-store" })
        : await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fresh: true, ...(orderIdFromQuery ? { orderId: orderIdFromQuery } : {}) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "对话暂时打不开");
      return { conversation: body.data.conversation, history: body.data.messages ?? [] };
    })());
    const load = async () => {
      const { conversation, history } = await openConversation();
      if (cancelled) return;
      const normalizedHistory: Message[] = history.map((message: { id: string; role: string; text: string; card?: unknown | null; createdAt: string | Date }) => ({ ...message, createdAt: String(message.createdAt) }));
      setConversationId(conversation.conversationId);
      if (conversation.orderId) {
        setOrderId(conversation.orderId);
        try { await Promise.all([loadOrder(conversation.orderId), loadInteractions(conversation.orderId)]); } catch (reason) { if (!cancelled) setOrderError(reason instanceof Error ? reason.message : "订单状态暂时打不开"); }
      }
      setMessages(normalizedHistory);
      setCards(historyCards(normalizedHistory, conversation.petDrafts ?? [], conversation.orderId));
      setStatus("ready");
    };
    load().catch((reason: unknown) => { if (cancelled) return; setError(reason instanceof Error ? reason.message : "对话暂时打不开"); setStatus("error"); });
    return () => { cancelled = true; };
  }, []);
  const send = async () => {
    if (!conversationId || !text.trim() || busy) return;
    const message = text.trim();
    const messageId = crypto.randomUUID();
    setText(""); setBusy(true); setError(""); setProgressSteps([]); setProgressActive(true);
    setMessages((current) => [...current, { id: messageId, role: "user", text: message, createdAt: new Date().toISOString() }]);
    try {
      const response = await fetch(`/api/conversations/${conversationId}/messages/stream`, {
        method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ messageId, message }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "消息没有送达");
      }
      if (!response.body) throw new Error("当前浏览器不支持实时回复");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalResponse: { text: string; cards: CardData[] } | undefined;
      const consume = (chunk: string) => {
        buffer += chunk;
        const parsed = streamEvents(buffer);
        buffer = parsed.remainder;
        for (const event of parsed.events) {
          if (event.type === "status") {
            setProgressSteps((current) => current.includes(event.message) ? current : [...current, event.message]);
          } else if (event.type === "done") {
            finalResponse = event.response;
          } else if (event.type === "error") {
            throw new Error("对话处理没有完成");
          }
        }
      };
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        consume(decoder.decode(next.value, { stream: true }));
      }
      consume(decoder.decode());
      if (!finalResponse) throw new Error("对话没有返回最终结果");
      setMessages((current) => [...current, { id: `assistant:${messageId}`, role: "assistant", text: finalResponse?.text ?? "", card: finalResponse?.cards, createdAt: new Date().toISOString() }]);
      setCards((current) => [...current, ...(finalResponse?.cards ?? [])]);
      setProgressSteps((current) => current.includes("已完成") ? current : [...current, "已完成"]);
      setProgressActive(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "消息没有送达");
      setProgressSteps((current) => current.includes("处理未完成") ? current : [...current, "处理未完成"]);
      setProgressActive(false);
    } finally { setBusy(false); }
  };
  const confirmPet = async (card: CardData) => { if (!conversationId || card.kind !== "PET_PROFILE_CONFIRM") return; const data = card.data; setBusy(true); try { const response = await fetch(`/api/conversations/${conversationId}/confirm-pet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draftId: data.draftId, draftRevision: data.revision }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "宠物档案没有保存"); setCards((current) => current.filter((item) => item.id !== card.id)); } catch (reason) { setError(reason instanceof Error ? reason.message : "宠物档案没有保存"); } finally { setBusy(false); } };
  const refreshOrder = async (id: string) => {
    try { setOrderError(""); await Promise.all([loadOrder(id), loadInteractions(id)]); }
    catch (reason) { setOrderError(reason instanceof Error ? reason.message : "订单状态暂时打不开"); }
  };
  const respondInteraction = async (interaction: PendingInteraction, action: "accept" | "decline" | "cancel", result: Record<string, unknown> = { source: "owner-card" }) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/agent/interactions/${encodeURIComponent(interaction.id)}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, result, idempotencyKey: `${interaction.id}:${action}` }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "交互响应没有保存");
      setInteractions((current) => current.filter((item) => item.id !== interaction.id));
      if (orderId) await refreshOrder(orderId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "交互响应没有保存"); }
    finally { setBusy(false); }
  };
  const saveLocation = async (interaction: PendingInteraction, district: string, method: "saved" | "preset" | "browser" | "manual") => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      const locationResponse = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ serviceAddressRef: `${method}:${district}`, district }) });
      const locationBody = await locationResponse.json();
      if (!locationResponse.ok) throw new Error(locationBody.error?.message ?? "服务地点没有保存");
      const response = await fetch(`/api/agent/interactions/${encodeURIComponent(interaction.id)}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "accept", result: { method, district, source: "location-card" }, idempotencyKey: `${interaction.id}:location:${method}:${district}` }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "地点确认没有保存");
      setInteractions((current) => current.filter((item) => item.id !== interaction.id));
      if (orderId) await refreshOrder(orderId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "地点确认没有保存"); }
    finally { setBusy(false); }
  };
  const saveConversationLocation = async (district: string, method: "saved" | "browser" | "manual") => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ serviceAddressRef: `${method}:${district}`, district }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "服务地点没有保存");
      setCards((current) => current.map((card) => {
        if (card.kind !== "REQUEST_CONFIRM") return card;
        const data = card.data;
        const known = data.known && typeof data.known === "object" && !Array.isArray(data.known) ? data.known as Record<string, unknown> : {};
        const missingRequired = Array.isArray(data.missingRequired) ? data.missingRequired.filter((field): field is string => typeof field === "string" && field !== "serviceAddressRef") : [];
        return { ...card, data: { ...data, known: { ...known, district, serviceAddressRef: `${method}:${district}` }, missingRequired, ownerQuestions: [] } };
      }));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "服务地点没有保存"); }
    finally { setBusy(false); }
  };
  const useConversationBrowserLocation = () => {
    if (!navigator.geolocation) { setError("当前浏览器不支持定位，请使用区级预置区域"); return; }
    setBusy(true); setError("");
    navigator.geolocation.getCurrentPosition(
      (position) => { const district = nearestDistrict(position.coords.latitude, position.coords.longitude); setBusy(false); void saveConversationLocation(district, "browser"); },
      () => { setBusy(false); setError("没有取得浏览器定位，请改用手动确认"); },
      { enableHighAccuracy: false, timeout: 8_000, maximumAge: 60_000 },
    );
  };
  const useBrowserLocation = (interaction: PendingInteraction) => {
    if (!navigator.geolocation) { setError("当前浏览器不支持定位，请使用区级预置区域"); return; }
    setBusy(true); setError("");
    navigator.geolocation.getCurrentPosition(
      (position) => { const district = nearestDistrict(position.coords.latitude, position.coords.longitude); setBusy(false); void saveLocation(interaction, district, "browser"); },
      () => { setBusy(false); setError("没有取得浏览器定位，请改用手动确认"); },
      { enableHighAccuracy: false, timeout: 8_000, maximumAge: 60_000 },
    );
  };
  const confirmRequest = async (card: CardData) => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      const missing = missingFields(card.data);
      if (missing.length > 0) {
        throw new Error(`请先补充${missing.map((field) => missingFieldLabels[field] ?? field).join("、")}，再生成照护方案`);
      }
      const known = card.data.known && typeof card.data.known === "object" && !Array.isArray(card.data.known) ? card.data.known as Record<string, unknown> : {};
      const response = await fetch("/api/orders/from-conversation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId, ...(typeof known.petId === "string" ? { petId: known.petId } : {}) }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "需求还不能建单");
      const created = body.data.order as { id: string; status: string };
      setOrderId(created.id);
      if (created.status !== "PLAN_REVIEW") throw new Error("需求信息还不完整，请继续在对话中补充后再生成方案");
      const draftResponse = await fetch(`/api/orders/${encodeURIComponent(created.id)}/contract`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "draft" }) });
      const draftBody = await draftResponse.json();
      if (!draftResponse.ok) throw new Error(draftBody.error?.message ?? "照护方案生成失败");
      setCards((current) => current.filter((item) => item.id !== card.id));
      await refreshOrder(created.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "需求还不能建单"); }
    finally { setBusy(false); }
  };
  const orderAction = async (path: string, body: unknown) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "操作没有完成");
      if (orderId) await refreshOrder(orderId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "操作没有完成"); }
    finally { setBusy(false); }
  };
  const rateOrder = async (kind: "plan" | "service", score: number) => {
    if (!orderId || !order || busy) return;
    await orderAction(`/api/orders/${encodeURIComponent(orderId)}/rating`, { kind, score, ...(kind === "plan" && order.agentSessions[0] ? { sessionId: order.agentSessions[0].id } : {}) });
  };
  const replan = async () => {
    const edit = window.prompt("请补充这次需要调整的事项（可留空使用上一版）", "") ?? "";
    await orderAction(`/api/orders/${encodeURIComponent(orderId ?? "")}/contract`, { action: "draft", ...(edit.trim() ? { ownerEdits: edit.trim() } : {}) });
  };
  const rendered = useMemo(() => messages.filter((item) => item.role !== "system"), [messages]);
  if (status === "loading") return <LoadingState title="正在打开和小栖的对话" />;
  if (status === "error") return <ErrorState title={error || "对话暂时打不开"} />;
  const activeContract = order?.contracts[0];
  const ratedPlan = Boolean(order?.eventsV13.some((event) => event.eventType === "PLAN_RATED"));
  const ratedService = Boolean(order?.eventsV13.some((event) => event.eventType === "SERVICE_RATED"));
  const stars = (kind: "plan" | "service", rated: boolean) => <div className="rating-row" aria-label={kind === "plan" ? "规划评分" : "服务评分"}>{[1, 2, 3, 4, 5].map((score) => <button className="rating-star" key={score} disabled={busy || rated} onClick={() => void rateOrder(kind, score)} aria-label={`${score} 分`}>{rated ? "★" : "☆"}</button>)}</div>;
  const planCard = order && order.status !== "NEEDS_INFO" && activeContract ? (() => {
    const tasks = activeContract.content.tasks ?? [];
    const previous = order.contracts.find((contract) => contract.version === activeContract.version - 1);
    const previousCodes = new Set((previous?.content.tasks ?? []).map((task) => task.code));
    return <Card><div className="section-heading"><h2>照护方案 v{activeContract.version}</h2><span className="tag tag-soft">{activeContract.approvalStatus === "ACTIVE" ? "协议已生效" : "AI 草案 · 待主人确认"}</span></div><p className="muted">{activeContract.approvalStatus === "ACTIVE" ? "方案已锁定，接下来匹配合适的宠托师。" : "这是待主人确认的规则/模型草案，确认前不会用于执行。"}</p><div className="stack" style={{ marginTop: 12 }}>{tasks.map((task) => { const personalized = (task.sources ?? []).some((source) => source.kind && source.kind !== "general_guidance"); const added = !previousCodes.has(task.code) && activeContract.version > 1; return <div className={`action-card${personalized || added ? " contract-highlight" : ""}`} key={task.code}><strong>{task.title}{added ? " · 本次新增" : personalized ? " · 个性化" : ""}</strong><span>{task.instruction ?? "按主人确认的安排执行"}</span>{personalized && <small className="muted">来源：{(task.sources ?? []).filter((source) => source.kind !== "general_guidance").slice(0, 2).map((source) => `${source.kind === "pet_profile" ? "档案" : "本次要求"}${source.field ? `·${source.field}` : ""}`).join("、")}</small>}{task.checks?.length ? <small className="muted">核验：{task.checks.map((check) => check.explanation ?? check.capability ?? "客观记录").join("；")}</small> : null}</div>; })}</div>{previous && <details><summary>查看与 v{previous.version} 的差异</summary><p className="muted">高亮项目为本次新增或来自档案/本次要求的个性化条目。</p></details>}<p className="muted">报价：{order.priceCents === null ? "待匹配服务方后计算" : `¥${(order.priceCents / 100).toFixed(2)}`}（后端按距离阶梯计算）</p>{activeContract.approvalStatus !== "ACTIVE" && <div className="quick-actions"><Button onClick={() => void orderAction(`/api/orders/${order.id}/contract`, { action: "approve", contractId: activeContract.id })} disabled={busy}>满意，继续</Button><Button variant="secondary" onClick={() => void replan()} disabled={busy}>重新规划</Button></div>}{activeContract.approvalStatus === "ACTIVE" && order.status === "PLAN_REVIEW" && <Button variant="secondary" onClick={() => void replan()} disabled={busy}>重新规划</Button>}{activeContract.approvalStatus === "ACTIVE" && <><p className="muted">给这次规划打分（每个方案版本一次）</p>{stars("plan", ratedPlan)}</>}</Card>;
  })() : null;
  const progressCard = order && ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED"].includes(order.status) ? <div className="conversation-message assistant conversation-action-message"><div className="conversation-message-content"><strong>当前进度 · {orderStatusLabels[order.status as keyof typeof orderStatusLabels] ?? order.status}</strong><p className="muted">{order.providerId ? "已进入服务方任务列表" : "正在匹配服务方"}。{order.status === "CONFIRMED" ? "宠托师已接单，等待开始履约。" : ""}</p>{order.status === "PROVIDER_PENDING" && <Link className="text-link" href={`/service?orderId=${encodeURIComponent(order.id)}`}>查看候选服务方</Link>}{order.visitsV13.length > 0 && <Link className="text-link" href={`/sitter/orders/${encodeURIComponent(order.id)}`}>查看任务线</Link>}</div></div> : null;
  const summaryCard = order && order.status === "COMPLETED" ? <div className="conversation-message assistant conversation-action-message"><div className="conversation-message-content"><strong>服务已完成</strong><p className="muted">报告依据已提交的任务结果、备注和照片生成；宠托师确认后才对主人开放。</p><div className="quick-actions"><Link className="ui-button ui-button-secondary" href={`/orders/${encodeURIComponent(order.id)}#service-report`}>查看完整报告</Link><Button onClick={() => void orderAction(`/api/orders/${encodeURIComponent(order.id)}/rating`, { kind: "service", score: 5 })} disabled={busy || ratedService}>确认验收并评分</Button></div>{stars("service", ratedService)}</div></div> : null;
  const interactionCards = interactions.map((interaction) => {
    if (interaction.toolName === "request_location") {
      return <LocationInteractionCard key={interaction.id} interaction={interaction} busy={busy} onSave={saveLocation} onBrowser={useBrowserLocation} onRespond={respondInteraction} />;
    }
    return <div className="conversation-message assistant conversation-action-message" key={interaction.id}><div className="conversation-message-content"><strong>{interaction.toolName === "request_photo" ? "需要补拍证据" : "请确认这一步"}</strong>{Array.isArray(interaction.input.questions) && <div className="stack" style={{ marginTop: 12 }}>{interaction.input.questions.map((question, index) => <p className="muted" key={`${interaction.id}-question-${index}`}>{typeof question === "object" && question && "question" in question ? String((question as { question: unknown }).question) : String(question)}</p>)}</div>}{interaction.toolName === "request_photo" && <p className="muted">请按协议使用站内相机完成采集；无法使用时可选择转人工。</p>}<div className="quick-actions"><Button onClick={() => void respondInteraction(interaction, "accept")} disabled={busy}>同意</Button><Button variant="secondary" onClick={() => void respondInteraction(interaction, "decline")} disabled={busy}>暂不同意</Button></div></div></div>;
  });
  const cardMessages = cards.map((card) => {
    const missing = missingFields(card.data);
    const isPetDraft = card.kind === "PET_PROFILE_CONFIRM";
    const isRequestDraft = card.kind === "REQUEST_CONFIRM";
    const title = isPetDraft ? "我整理了一只宠物档案" : isRequestDraft ? "我整理了这次照护需求" : card.kind;
    return <div className="conversation-message assistant conversation-action-message" key={card.id}>
      <div className="conversation-message-content">
        <strong>{title}</strong>
        {fields(card.data).map((line) => <p className="muted" key={line}>{line}</p>)}
        {isRequestDraft && missing.includes("serviceAddressRef") && <div className="conversation-clarification"><strong>还需要确认服务地点</strong><p className="muted">只记录区级地点用于匹配，原始坐标不会显示或写入日志。</p><ConversationLocationPicker busy={busy} onSave={saveConversationLocation} onBrowser={useConversationBrowserLocation} /></div>}
        {isRequestDraft && missing.length > 0 && <div className="conversation-clarification"><strong>还需要确认</strong><p className="muted">{nextQuestion(card.data) ?? "请在输入框补充标记的信息后再生成方案。"}</p><small>缺少：{missing.map((field) => missingFieldLabels[field] ?? field).join("、")}</small><p className="muted">补充完整后，这里会出现生成规划的按钮。</p></div>}
        {isPetDraft && <Button variant="secondary" onClick={() => void confirmPet(card)} disabled={busy}>确认这只宠物</Button>}
        {isRequestDraft && missing.length === 0 && <Button onClick={() => void confirmRequest(card)} disabled={busy}>确认需求并生成规划</Button>}
      </div>
    </div>;
  });
  return <div className="stack conversation-page"><section className="conversation-shell"><p className="muted">小栖会用对话整理需求，完整后生成一张照护方案。</p><div className="conversation-list" aria-live="polite">{rendered.length ? rendered.map((message) => <div className={`conversation-message ${message.role}`} key={message.id}><span>{message.text}</span></div>) : <p className="muted">例如：我有两只猫，小雪怕生，需要下周一上门喂食。</p>}{progressSteps.length > 0 && <div className={`conversation-message assistant conversation-progress${progressActive ? " is-active" : ""}`} role="status" aria-live="polite"><span>{progressActive ? `小栖正在处理：${progressSteps[progressSteps.length - 1]}` : `本次处理进度：${progressSteps.join("、")}`}</span></div>}</div><div className="conversation-composer"><textarea className="ui-input" rows={1} value={text} onChange={(event) => setText(event.target.value)} placeholder="说说宠物和这次照护需求" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} /><Button onClick={() => void send()} disabled={busy || !text.trim()}>{busy ? "正在整理" : "发送"}</Button></div></section>{error && <div className="conversation-message assistant conversation-error"><span>{error}</span></div>}{orderError && <div className="conversation-message assistant conversation-error"><span>{orderError}</span></div>}{interactionCards}{cardMessages}{order?.status === "NEEDS_INFO" && <div className="conversation-message assistant conversation-error"><span>需求还不完整，请继续在对话中补充服务时间、地点、宠物和预算。</span></div>}{planCard}{progressCard}{summaryCard}</div>;
}
