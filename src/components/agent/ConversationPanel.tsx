"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ContractReview, type ContractReviewData } from "./ContractReview";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";
import { orderStatusLabels } from "@/lib/status-labels";

type CardData = { id: string; kind: string; mode?: "fake" | "real"; requiresConfirmation: boolean; data: Record<string, unknown> };
type StreamEvent =
  | { type: "status"; message: string }
  | { type: "text"; delta: string }
  | { type: "card"; card: CardData }
  | { type: "done"; response: { text: string; cards: CardData[]; mode?: "fake" | "real"; replyMode?: "fake" | "real" } }
  | { type: "error"; code: string };
type Message = { id: string; role: string; text: string; card?: unknown | null; createdAt: string; mode?: "fake" | "real"; replyMode?: "fake" | "real" };
type OrderView = {
  id: string;
  status: string;
  source: string;
  viewerRole: "owner" | "provider";
  priceCents: number | null;
  providerId: string | null;
  serviceAddress?: { label: string; city: string; district: string; detail: string } | null;
  contractReview?: ContractReviewData;
  contracts: Array<{ id: string; version: number; approvalStatus: string; content: { tasks?: Array<{ code: string; title: string; instruction?: string; evidenceRequirements?: string[]; sources?: Source[]; checks?: Array<{ capability?: string; explanation?: string }> }>; specialInstructions?: Array<{ id: string; text: string; sources: Source[] }>; prohibitions?: Array<{ id: string; text: string; sources: Source[] }>; omittedTasks?: Array<{ code: string; sources: Source[] }>; conflicts?: Array<{ code: string; question: string; sources: Source[] }> } }>;
  visitsV13: Array<{ id: string; tasks: Array<{ id: string; title: string; status: string }> }>;
  eventsV13: Array<{ id: string; eventType: string; createdAt: string }>;
  reportsV13: Array<{ id: string; status: string }>;
  agentSessions: Array<{ id: string }>;
};
type Source = { field?: string; text?: string; source?: string; kind?: string; displayLabel?: string };
type ConversationState = { conversationId: string; orderId?: string; petDrafts: Array<{ draftId: string; confirmedPetId?: string } & Record<string, unknown>>; requestDraft?: { draftId: string } & Record<string, unknown> };
type PendingInteraction = { id: string; toolName: string; stage: string; input: Record<string, unknown>; expiresAt: string };
type QuickRepliesView = { subject?: string; target: string; kind: "choice" | "address"; items: Array<{ label: string; value: string }>; other?: { label: string; input: "text" | "datetime" | "number"; placeholder?: string; prefix?: string; suffix?: string } };
const labels: Record<string, string> = { name: "名字", species: "种类", color: "毛色", birthApprox: "年龄", personality: "性格", diet: "饮食", taboos: "禁忌", healthNotes: "健康备注", careNotes: "照护备注", serviceType: "服务类型", petId: "服务宠物", preferredStart: "开始时间", preferredEnd: "结束时间", district: "服务区域", serviceAddressRef: "服务地点", durationMinutes: "时长（分钟）", budgetCents: "预算", feedingAmountG: "喂食量（克）", specialRequirements: "特殊要求", LOCATION_EVENT: "位置记录", IN_APP_IMAGE: "现场照片", FEED_AMOUNT_TEXT: "喂食量文字", BEFORE_IMAGE: "服务前照片", AFTER_IMAGE: "服务后照片", OBSERVATION_TEXT: "观察记录", CHECKOUT_EVENT: "签退记录", FINAL_CHECKLIST: "终检清单", CAT_HOME_VISIT: "猫咪上门基础照护", PET_HOME_VISIT: "宠物上门基础照护", owner_message: "主人原话", USER_MESSAGE: "主人原话", pet_profile: "宠物档案", provider_offer: "服务方报价", request: "照护需求", service_history: "服务历史", general_guidance: "通用指引" };
function missingFields(data: Record<string, unknown>): string[] {
  return Array.isArray(data.missingRequired) ? data.missingRequired.filter((value): value is string => typeof value === "string") : [];
}
function display(value: unknown, key = ""): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map((item) => display(item)).filter(Boolean).join("、");
  if (typeof value === "object") return Object.entries(value).map(([name, item]) => `${labels[name] ?? name}：${display(item, name)}`).join("；");
  if (key === "budgetCents" && typeof value === "number") return `¥${(value / 100).toFixed(2)}`;
  return labels[String(value)] ?? String(value);
}
function sourceLines(sources: Source[] | undefined) { return (sources ?? []).map((source) => `${labels[source.source ?? source.kind ?? ""] ?? source.displayLabel ?? "来源"}${source.field ? ` · ${labels[source.field] ?? source.field}` : ""}：${source.text ?? ""}`); }
function draftCards(state: ConversationState, history: Message[]): CardData[] {
  const modes = new Map<string, "fake" | "real">();
  for (const message of history) if (Array.isArray(message.card)) for (const card of message.card as CardData[]) if (card && typeof card.id === "string" && (card.mode === "fake" || card.mode === "real")) modes.set(card.id, card.mode);
  const pets: CardData[] = (state.petDrafts ?? []).filter((draft) => !draft.confirmedPetId).map((draft) => ({ id: draft.draftId, kind: "PET_PROFILE_CONFIRM", mode: modes.get(draft.draftId), requiresConfirmation: true, data: draft }));
  if (state.requestDraft) pets.push({ id: state.requestDraft.draftId, kind: "REQUEST_CONFIRM", mode: modes.get(state.requestDraft.draftId), requiresConfirmation: true, data: state.requestDraft });
  return pets;
}
function draftDetails(card: CardData) {
  const data = card.data;
  const values = (card.kind === "PET_PROFILE_CONFIRM" ? data.fields : data.known) as Record<string, unknown> | undefined;
  const missing = (card.kind === "PET_PROFILE_CONFIRM" ? data.missingFields : data.missingRequired) as string[] | undefined;
  const questions = data.ownerQuestions as string[] | undefined;
  const sources = data.sourceSpans as Source[] | undefined;
  return <div className="stack" style={{ marginTop: 12 }}>{Object.entries(values ?? {}).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => <p className="muted" key={key}>{labels[key] ?? key}：{key === "serviceAddressRef" ? "已选择保存的地址" : display(value, key)}</p>)}{Boolean(missing?.length) && <p className="muted">待补充：{missing?.map((item) => labels[item] ?? item).join("、")}</p>}{questions?.map((question) => <p key={question}>{question}</p>)}{sourceLines(sources?.filter((source) => source.field !== "serviceAddressRef")).map((line, index) => <p className="muted" key={index}>来源：{line}</p>)}</div>;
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

export function ConversationPanel({ modelStatus }: { modelStatus: string }) {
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
  const [quick, setQuick] = useState<QuickRepliesView | null>(null);
  const [quickOther, setQuickOther] = useState(false);
  const [quickOtherText, setQuickOtherText] = useState("");
  const messageEndRef = useRef<HTMLDivElement>(null);
  const [pending, setPending] = useState<{ id: string; message: string }>();
  const textRef = useRef(text);
  textRef.current = text;
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [orderError, setOrderError] = useState("");
  const openingRef = useRef<Promise<{ conversation: ConversationState; history: Message[]; quickReplies: QuickRepliesView | null }> | null>(null);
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
    const load = async () => {
      const opened = openingRef.current ?? (openingRef.current = (async () => {
        const query = new URLSearchParams(window.location.search);
        const requestedId = query.get("conversationId");
        const orderIdFromQuery = query.get("orderId");
        const response = requestedId
          ? await fetch(`/api/conversations/${encodeURIComponent(requestedId)}`, { cache: "no-store" })
          : await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fresh: true, ...(orderIdFromQuery ? { orderId: orderIdFromQuery } : {}) }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message ?? "对话暂时打不开");
        return { conversation: body.data.conversation as ConversationState, history: (body.data.messages ?? []) as Message[], quickReplies: (body.data.quickReplies ?? null) as QuickRepliesView | null };
      })());
      const { conversation, history, quickReplies } = await opened;
      if (cancelled) return;
      setQuick(quickReplies);
      const normalizedHistory: Message[] = history.map((message: { id: string; role: string; text: string; card?: unknown | null; createdAt: string | Date }) => ({ ...message, createdAt: String(message.createdAt) }));
      setConversationId(conversation.conversationId);
      if (conversation.orderId) {
        setOrderId(conversation.orderId);
        try { await Promise.all([loadOrder(conversation.orderId), loadInteractions(conversation.orderId)]); } catch (reason) { if (!cancelled) setOrderError(reason instanceof Error ? reason.message : "订单状态暂时打不开"); }
      }
      setMessages(normalizedHistory);
      setCards(draftCards(conversation as ConversationState, normalizedHistory));
      setStatus("ready");
    };
    load().catch((reason: unknown) => { if (cancelled) return; setError(reason instanceof Error ? reason.message : "对话暂时打不开"); setStatus("error"); });
    return () => { cancelled = true; };
  }, []);
  const send = async (retry?: { id: string; message: string }) => {
    if (!conversationId || busy || (!retry && pending && pending.message !== text.trim())) return;
    const message = retry?.message ?? text.trim();
    if (!message) return;
    const attempt = retry ?? (pending?.message === message ? pending : { id: crypto.randomUUID(), message });
    setBusy(true); setError(""); setProgressSteps([]); setProgressActive(true); setQuick(null); setQuickOther(false);
    setMessages((current) => current.some((item) => item.id === attempt.id) ? current : [...current, { id: attempt.id, role: "user", text: message, createdAt: new Date().toISOString() }]);
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages/stream`, {
        method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ messageId: attempt.id, message }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "消息没有送达");
      }
      if (!response.body) throw new Error("当前浏览器不支持实时回复");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finalResponse: { text: string; cards: CardData[]; mode?: "fake" | "real"; replyMode?: "fake" | "real"; quickReplies?: QuickRepliesView } | undefined;
      const consume = (chunk: string) => {
        buffer += chunk;
        const parsed = streamEvents(buffer);
        buffer = parsed.remainder;
        for (const event of parsed.events) {
          if (event.type === "status") setProgressSteps((current) => current.includes(event.message) ? current : [...current, event.message]);
          else if (event.type === "done") finalResponse = event.response;
          else if (event.type === "error") throw new Error("对话处理没有完成");
        }
      };
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        consume(decoder.decode(next.value, { stream: true }));
      }
      consume(decoder.decode() + "\n\n");
      if (!finalResponse) throw new Error("对话没有返回最终结果");
      const result = finalResponse;
      setQuick(result.quickReplies ?? null);
      setMessages((current) => [...current.filter((item) => item.id !== `assistant:${attempt.id}`), { id: `assistant:${attempt.id}`, role: "assistant", text: result.text, card: result.cards, mode: result.mode, replyMode: result.replyMode, createdAt: new Date().toISOString() }]);
      setCards((current) => [...current.filter((item) => !result.cards.some((card) => card.id === item.id || (card.kind === "REQUEST_CONFIRM" && item.kind === "REQUEST_CONFIRM"))), ...result.cards]);
      if (textRef.current.trim() === message) setText("");
      setPending(undefined);
      // 处理完成后不保留“思维链”：直接展示结果，用户发现问题可以继续补充。
      setProgressSteps([]);
    } catch (reason) {
      setPending(attempt); setError(reason instanceof Error ? reason.message : "消息没有送达");
      setProgressSteps((current) => current.includes("处理未完成") ? current : [...current, "处理未完成"]);
    } finally { setProgressActive(false); setBusy(false); }
  };
  const confirmPet = async (card: CardData) => { if (!conversationId || card.kind !== "PET_PROFILE_CONFIRM") return; const data = card.data; setBusy(true); try { const response = await fetch(`/api/conversations/${conversationId}/confirm-pet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draftId: data.draftId, draftRevision: data.revision }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "宠物档案没有保存"); setCards((current) => current.filter((item) => item.id !== card.id)); } catch (reason) { setError(reason instanceof Error ? reason.message : "宠物档案没有保存"); } finally { setBusy(false); } };
  const refreshOrder = async (id: string) => {
    try { setOrderError(""); await Promise.all([loadOrder(id), loadInteractions(id)]); }
    catch (reason) { setOrderError(reason instanceof Error ? reason.message : "订单状态暂时打不开"); }
  };
  const respondInteraction = async (interaction: PendingInteraction, action: "accept" | "decline") => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (interaction.toolName === "request_location" && action === "accept") {
        if (!conversationId) throw new Error("请先选择已保存的服务地址");
        const locationResponse = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}`, { cache: "no-store" });
        const locationBody = await locationResponse.json();
        if (!locationResponse.ok) throw new Error(locationBody.error?.message ?? "服务地址读取失败");
        if (!locationBody.data.conversation?.context?.serviceAddressRef) throw new Error("请先选择已保存的服务地址");
      }
      const response = await fetch(`/api/agent/interactions/${encodeURIComponent(interaction.id)}/respond`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, result: { source: interaction.toolName === "request_location" ? "address-book" : "owner-card" }, idempotencyKey: `${interaction.id}:${action}` }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "交互响应没有保存");
      setInteractions((current) => current.filter((item) => item.id !== interaction.id));
      if (orderId) await refreshOrder(orderId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "交互响应没有保存"); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (!orderId) return;
    const refresh = () => { if (document.visibilityState === "visible") void refreshOrder(orderId); };
    const timer = window.setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  // The order ID determines the subscription lifetime.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);
  const confirmRequest = async (card: CardData) => {
    if (!conversationId || busy) return;
    setBusy(true); setError("");
    try {
      const missing = missingFields(card.data);
      if (missing.length > 0) {
        throw new Error(`请先补充${missing.map((field) => labels[field] ?? field).join("、")}，再生成照护方案`);
      }
      const known = card.data.known && typeof card.data.known === "object" && !Array.isArray(card.data.known) ? card.data.known as Record<string, unknown> : {};
      // 建单 + AI 规划要等几秒到十几秒：实时显示正在做什么（只显示步骤，不显示模型思考），完成后只留结果
      setProgressSteps([]); setProgressActive(true);
      const push = (message: string) => setProgressSteps((current) => current.includes(message) ? current : [...current, message]);
      const response = await fetch("/api/orders/from-conversation/stream", { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ conversationId, ...(typeof known.petId === "string" ? { petId: known.petId } : {}) }) });
      if (!response.ok || !response.body) {
        const failure = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        throw new Error(failure?.error?.message ?? "需求还不能建单");
      }
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      let body: { data: { order: { id: string; status: string } } } | undefined;
      const consume = (chunk: string) => {
        buffer += chunk;
        const parts = buffer.split("\n\n"); buffer = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((item) => item.startsWith("data: ")); if (!line) continue;
          const event = JSON.parse(line.slice(6)) as { type: string; message?: string; data?: { order: { id: string; status: string } } };
          if (event.type === "status" && event.message) push(event.message);
          else if (event.type === "done" && event.data) body = { data: event.data };
          else if (event.type === "error") throw new Error(event.message ?? "需求还不能建单");
        }
      };
      while (true) { const next = await reader.read(); if (next.done) break; consume(decoder.decode(next.value, { stream: true })); }
      consume(decoder.decode() + "\n\n");
      if (!body) throw new Error("需求还不能建单");
      const created = body.data.order as { id: string; status: string };
      setOrderId(created.id);
      await refreshOrder(created.id);
      if (created.status !== "PLAN_REVIEW") throw new Error("需求信息还不完整，请继续在对话中补充后再生成方案");
      push("正在整理照护协议和任务清单");
      const draftResponse = await fetch(`/api/orders/${encodeURIComponent(created.id)}/contract`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "draft" }) });
      const draftBody = await draftResponse.json();
      if (!draftResponse.ok) throw new Error(draftBody.error?.message ?? "照护方案生成失败");
      setCards((current) => current.filter((item) => item.id !== card.id));
      await refreshOrder(created.id);
      setProgressSteps([]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "需求还不能建单"); }
    finally { setProgressActive(false); setBusy(false); }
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
  useEffect(() => { messageEndRef.current?.scrollIntoView({ block: "nearest" }); }, [messages, progressSteps]);
  if (status === "loading") return <LoadingState title="正在打开和小栖的对话" />;
  if (status === "error") return <ErrorState title={error || "对话暂时打不开"} />;
  const activeContract = order?.contracts[0];
  const ratedPlan = Boolean(order?.eventsV13.some((event) => event.eventType === "PLAN_RATED"));
  const ratedService = Boolean(order?.eventsV13.some((event) => event.eventType === "SERVICE_RATED"));
  const stars = (kind: "plan" | "service", rated: boolean) => <div className="rating-row" aria-label={kind === "plan" ? "规划评分" : "服务评分"}>{[1, 2, 3, 4, 5].map((score) => <button className="rating-star" key={score} disabled={busy || rated} onClick={() => void rateOrder(kind, score)} aria-label={`${score} 分`}>{rated ? "★" : "☆"}</button>)}</div>;
  const previousContract = activeContract && order?.contracts.find((contract) => contract.version === activeContract.version - 1);
  const taskKey = (task: { code: string; subject?: { petId: string } }) => `${task.code}:${task.subject?.petId ?? ""}`;
  const previousCodes = new Set((previousContract?.content.tasks ?? []).map(taskKey));
  const planCard = order && order.status !== "NEEDS_INFO" && activeContract ? <Card>
    <div className="section-heading"><h2>照护方案 v{activeContract.version}</h2><span className="tag tag-soft">{activeContract.approvalStatus === "ACTIVE" ? "双方已确认" : activeContract.approvalStatus === "OWNER_CONFIRMED" ? "等待服务方确认" : "草案"}</span></div>
    <p className="muted">{activeContract.approvalStatus === "ACTIVE" ? "双方已确认，方案已生效。" : "以下内容由 AI 整理，双方确认前不会用于执行。"}</p>
    <div className="stack" style={{ marginTop: 12 }}>{(activeContract.content.tasks ?? []).map((task) => {
      const personalized = (task.sources ?? []).some((source) => source.kind && source.kind !== "general_guidance");
      const added = Boolean(previousContract && !previousCodes.has(taskKey(task)));
      return <div className={`action-card${personalized || added ? " contract-highlight" : ""}`} key={taskKey(task)}>
        <strong>{task.title}{added ? " · 本次新增" : personalized ? " · 个性化" : ""}</strong>
        <span>{task.instruction ?? "按主人确认的安排执行"}</span>
        {Boolean(task.evidenceRequirements?.length) && <span>必需证据：{display(task.evidenceRequirements)}</span>}
        {sourceLines(task.sources).map((line, index) => <span key={index}>来源：{line}</span>)}
        {Boolean(task.checks?.length) && <small className="muted">核验：{task.checks?.map((check) => check.explanation ?? check.capability ?? "客观记录").join("；")}</small>}
      </div>;
    })}</div>
    {previousContract && <details><summary>查看与 v{previousContract.version} 的差异</summary><p className="muted">高亮项目为本次新增或来自档案、主人要求的个性化条目。</p></details>}
    {activeContract.content.specialInstructions?.map((item) => <p className="muted" key={item.id}>特殊要求：{item.text}；{sourceLines(item.sources).join("；")}</p>)}
    {activeContract.content.prohibitions?.map((item) => <p className="muted" key={item.id}>禁忌：{item.text}；{sourceLines(item.sources).join("；")}</p>)}
    {activeContract.content.omittedTasks?.map((item) => <p className="muted" key={item.code}>已省略任务：{item.code}；{sourceLines(item.sources).join("；")}</p>)}
    {activeContract.content.conflicts?.map((item) => {
      const resolved = Boolean(order.contractReview?.conflicts?.find((conflict) => conflict.code === item.code)?.resolved && (order.contractReview.resolutionEventIds?.length ?? 0) >= 2);
      return <p key={item.code}>{resolved ? "双方已确认" : "待双方确认"}：{resolved ? item.question.replace(/^待双方确认[：:]\s*/, "") : item.question}；{sourceLines(item.sources).join("；")}</p>;
    })}
    <p className="muted">报价：{order.priceCents === null ? "待匹配服务方后计算" : `¥${(order.priceCents / 100).toFixed(2)}`}（后端按距离阶梯计算）</p>
    {order.status === "PLAN_REVIEW" && !order.contractReview?.ownerConfirmed && <Button variant="secondary" onClick={() => void replan()} disabled={busy}>重新规划</Button>}
    {activeContract.approvalStatus === "ACTIVE" && <><p className="muted">给这次规划打分（每个方案版本一次）</p>{stars("plan", ratedPlan)}</>}
  </Card> : null;
  const progressCard = order && ["PROVIDER_PENDING", "CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED"].includes(order.status) ? <Card><div className="section-heading"><h2>当前进度</h2><span className="tag tag-soft">{orderStatusLabels[order.status as keyof typeof orderStatusLabels] ?? order.status}</span></div><ol className="steps">{["匹配宠托师", "宠托师已接单", "已出发", "任务进行中", "任务完成"].map((label, index) => { const done = index === 0 ? Boolean(order.providerId) : index === 1 ? ["CONFIRMED", "IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED"].includes(order.status) : index === 2 ? order.eventsV13.some((event) => event.eventType === "PROVIDER_DEPARTED") : index === 3 ? ["IN_PROGRESS", "SUBMITTED", "ACCEPTANCE_PENDING", "COMPLETED"].includes(order.status) : order.status === "COMPLETED"; return <li key={label}><span className={`dot ${done ? "done" : ""}`}>{done ? "✓" : ""}</span><span>{label}{index === 0 && order.providerId ? " · 已进入服务方任务列表" : ""}</span></li>; })}</ol>{order.status === "PROVIDER_PENDING" && <a className="text-link" href="#contract-review">查看报价与服务方</a>}{order.status === "CONFIRMED" && <p className="muted">宠托师已接单，等待开始履约。</p>}{order.visitsV13.length > 0 && <Link className="text-link" href={`/orders/${encodeURIComponent(order.id)}`}>查看任务线</Link>}</Card> : null;
  const summaryCard = order && order.status === "COMPLETED" ? <Card><div className="section-heading"><h2>服务完成摘要</h2><span className="tag tag-soft">已完成</span></div><p className="muted">报告依据已提交的任务结果、备注和照片生成；宠托师确认后才对主人开放。</p><div className="quick-actions"><Link className="ui-button ui-button-secondary" href={`/orders/${encodeURIComponent(order.id)}#service-report`}>查看完整报告</Link></div>{stars("service", ratedService)}</Card> : null;
  const interactionCards = interactions.map((interaction) => <Card key={interaction.id}><div className="section-heading"><h2>{interaction.toolName === "request_location" ? "确认服务地点" : interaction.toolName === "request_photo" ? "需要补拍证据" : "请确认这一步"}</h2><span className="tag tag-soft">待你回应</span></div>
    {interaction.toolName === "request_location" ? <><p className="muted">请从地址簿选用已保存的地址；详细地址不会进入模型上下文。</p>{conversationId && <Link className="ui-button ui-button-secondary" href={`/addresses?conversationId=${encodeURIComponent(conversationId)}`}>选择服务地址 →</Link>}</> : <p className="muted">{typeof interaction.input.instruction === "string" ? interaction.input.instruction : "请核对本次请求。"}</p>}
    <div className="quick-actions"><Button disabled={busy} onClick={() => void respondInteraction(interaction, "accept")}>{interaction.toolName === "request_location" ? "已选地址，继续" : "同意"}</Button><Button variant="secondary" disabled={busy} onClick={() => void respondInteraction(interaction, "decline")}>暂不同意</Button></div>
  </Card>);
  return <section className="conversation-shell" aria-label="对话">
    <div className="conversation-list" aria-live="polite">
      <p className="muted">{modelStatus}；小栖只整理草稿，不会替你确认。</p>
      {rendered.length ? rendered.map((message) => <div className={`conversation-message ${message.role}`} key={message.id}><span>{message.text}{(message.replyMode || message.mode) && <small className="conversation-mode">{message.replyMode === "real" ? `本次：模型生成回复${message.mode === "fake" ? "；资料提取：规则回退" : ""}` : message.replyMode === "fake" && message.mode === "real" ? "本次：规则回复，模型参与解析" : message.mode === "real" ? "本次：模型参与解析" : "本次：fake/规则"}</small>}</span></div>) : <p className="muted">例如：我有两只猫，小雪怕生，需要下周一上门喂食。</p>}{progressSteps.length > 0 && <div className={`conversation-progress${progressActive ? " is-active" : ""}`} role="status" aria-live="polite"><strong>{progressActive ? "小栖正在处理" : "本次处理进度"}</strong><ol>{progressSteps.map((step, index) => <li key={`${step}-${index}`}><span>{progressActive && index === progressSteps.length - 1 ? "…" : "✓"}</span>{step}</li>)}</ol></div>}<div ref={messageEndRef} />
      {error && <StatusCard type="error" title="这一步没有完成" description={error} />}{pending && <p className="muted">请先重试未送达的消息；你新输入的文字会保留。</p>}{pending && <Button variant="secondary" disabled={busy} onClick={() => void send(pending)}>重试未送达的消息</Button>}{orderError && <><StatusCard type="error" title="订单状态暂时打不开" description={orderError} />{orderId && <Button variant="secondary" onClick={() => void refreshOrder(orderId)}>重新加载订单</Button>}</>}{interactionCards}{cards.filter((card) => card.kind !== "REQUEST_CONFIRM" || !orderId || order?.status === "NEEDS_INFO").map((card) => <Card key={card.id}><div className="section-heading"><h2>{card.kind === "PET_PROFILE_CONFIRM" ? "宠物档案草稿" : card.kind === "REQUEST_CONFIRM" ? "照护方案" : card.kind}</h2><span className="tag tag-soft">{card.kind === "REQUEST_CONFIRM" ? (Array.isArray(card.data.missingRequired) && card.data.missingRequired.length ? "待补充" : "待确认") : card.mode === "fake" ? "规则草稿" : card.mode === "real" ? "模型草稿" : "草稿"}</span></div><div className="stack" style={{ marginTop: 12 }}>{draftDetails(card)}</div>{card.kind === "PET_PROFILE_CONFIRM" && <Button variant="secondary" onClick={() => void confirmPet(card)} disabled={busy}>确认这只宠物</Button>}{card.kind === "REQUEST_CONFIRM" && <><p className="muted">信息整理：{card.mode === "real" ? "模型" : "规则"}；价格与协议仍需双方确认。</p>{conversationId && <Link className="ui-button ui-button-secondary" href={`/addresses?conversationId=${encodeURIComponent(conversationId)}`}>选择或更换服务地址 →</Link>}{missingFields(card.data).length > 0 ? <div className="conversation-clarification"><strong>还需要确认</strong><p className="muted">{Array.isArray(card.data.ownerQuestions) && card.data.ownerQuestions.length ? String(card.data.ownerQuestions[0]) : "请在对话中补充缺少的信息。"}</p><small>缺少：{missingFields(card.data).map((field) => labels[field] ?? field).join("、")}</small></div> : <Button onClick={() => void confirmRequest(card)} disabled={busy}>确认需求并建单</Button>}</>}</Card>)}{order?.status === "NEEDS_INFO" && <Card><StatusCard type="loading" title="还需要补充需求" description="请回到对话补充服务时间、地点、宠物和预算，确认后才能生成方案。" /></Card>}{order?.status === "PLAN_REVIEW" && !activeContract && <Card><p>照护方案尚未生成。</p><Button disabled={busy} onClick={() => void orderAction(`/api/orders/${encodeURIComponent(order.id)}/contract`, { action: "draft" })}>重试生成方案</Button></Card>}{planCard}{order?.contractReview && ["DRAFT", "NEEDS_INFO", "PLAN_REVIEW", "PROVIDER_PENDING"].includes(order.status) && <div id="contract-review">{order.status === "PLAN_REVIEW" && conversationId && !order.contractReview.ownerConfirmed && <Card><h2>本次服务地址</h2><p className="muted">{order.serviceAddress ? `${order.serviceAddress.label} · ${order.serviceAddress.city}${order.serviceAddress.district}${order.serviceAddress.detail}` : "尚未选择保存的详细地址；候选距离目前按区中心估算。"}</p><Link className="text-link" href={`/addresses?conversationId=${encodeURIComponent(conversationId)}`}>选择或更换服务地址 →</Link></Card>}<ContractReview key={order.id} id={order.id} status={order.status} role="owner" review={order.contractReview} refresh={() => refreshOrder(order.id)} /></div>}{progressCard}{summaryCard}
    </div>
    {quick && quick.kind === "choice" && !busy && !pending && <div className="quick-replies" data-testid="quick-replies" style={{ display: "flex", flexWrap: "wrap", gap: 8, padding: "6px 0" }}>
      {quick.subject && <span className="muted" style={{ width: "100%" }} data-testid="quick-subject">给「{quick.subject}」选一个：</span>}
      {quick.items.map((item) => <button key={item.value} type="button" className="ui-button secondary" onClick={() => void send({ id: crypto.randomUUID(), message: item.value })}>{item.label}</button>)}
      {quick.other && <button type="button" className="ui-button secondary" onClick={() => setQuickOther(true)}>✎ {quick.other.label}</button>}
      {quick.other && quickOther && <span style={{ display: "flex", gap: 6, width: "100%" }}>
        <input className="ui-input" aria-label={quick.other.label} type={quick.other.input === "datetime" ? "datetime-local" : quick.other.input === "number" ? "number" : "text"} placeholder={quick.other.placeholder} value={quickOtherText} onChange={(event) => setQuickOtherText(event.target.value)} />
        <button type="button" className="ui-button" disabled={!quickOtherText.trim()} onClick={() => {
          const other = quick.other!; const raw = quickOtherText.trim(); let message = raw;
          if (other.input === "datetime") { const at = new Date(raw); if (Number.isNaN(at.getTime())) return; message = `${at.getFullYear()}年${at.getMonth() + 1}月${at.getDate()}日${at.getHours()}:${String(at.getMinutes()).padStart(2, "0")}开始`; }
          else if (other.input === "number") message = `${other.prefix ?? ""}${raw}${other.suffix ?? ""}`;
          setQuickOtherText(""); setQuickOther(false); void send({ id: crypto.randomUUID(), message });
        }}>确定</button>
      </span>}
    </div>}
    <div className="conversation-composer"><textarea className="ui-input" rows={2} value={text} onChange={(event) => setText(event.target.value)} placeholder="说说宠物和这次照护需求" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} /><Button onClick={() => void send()} disabled={busy || !text.trim() || Boolean(pending && pending.message !== text.trim())}>{busy ? "正在整理" : "发送"}</Button></div>
  </section>;
}
