"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, ErrorState, LoadingState, StatusCard } from "@/components/ui";

type CardData = { id: string; kind: string; mode: "fake" | "real"; requiresConfirmation: boolean; data: Record<string, unknown> };
type Message = { id: string; role: string; text: string; card?: unknown | null; createdAt: string };
function fields(data: Record<string, unknown>) { return Object.entries(data).filter(([key, value]) => !["sourceSpans", "missingFields", "ownerQuestions", "draftId", "revision", "requestId"].includes(key) && value !== undefined && value !== null).map(([key, value]) => `${key}：${Array.isArray(value) ? value.join("、") : String(value)}`); }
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

export function ConversationPanel() {
  const router = useRouter();
  const [conversationId, setConversationId] = useState<string>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [cards, setCards] = useState<CardData[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const latestResponse = await fetch("/api/conversations", { cache: "no-store" });
      const latestBody = await latestResponse.json();
      if (!latestResponse.ok) throw new Error(latestBody.error?.message ?? "对话暂时打不开");
      let conversation = latestBody.data.conversation;
      let history = latestBody.data.messages ?? [];
      if (!conversation) {
        const createdResponse = await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
        const createdBody = await createdResponse.json();
        if (!createdResponse.ok) throw new Error(createdBody.error?.message ?? "对话暂时打不开");
        conversation = createdBody.data.conversation;
        // A concurrent tab may have supplied the existing session. Reload its
        // history so the UI still opens the single owner conversation.
        const refreshed = await fetch("/api/conversations", { cache: "no-store" });
        if (refreshed.ok) {
          const refreshedBody = await refreshed.json();
          conversation = refreshedBody.data.conversation ?? conversation;
          history = refreshedBody.data.messages ?? history;
        }
      }
      if (cancelled) return;
      const normalizedHistory: Message[] = history.map((message: { id: string; role: string; text: string; card?: unknown | null; createdAt: string | Date }) => ({ ...message, createdAt: String(message.createdAt) }));
      setConversationId(conversation.conversationId);
      setMessages(normalizedHistory);
      setCards(historyCards(normalizedHistory, conversation.petDrafts ?? [], conversation.orderId));
      setStatus("ready");
    };
    load().catch((reason: unknown) => { if (cancelled) return; setError(reason instanceof Error ? reason.message : "对话暂时打不开"); setStatus("error"); });
    return () => { cancelled = true; };
  }, []);
  const send = async () => { if (!conversationId || !text.trim() || busy) return; const message = text.trim(); setText(""); setBusy(true); setError(""); try { const response = await fetch(`/api/conversations/${conversationId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId: crypto.randomUUID(), message }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "消息没有送达"); const result = body.data.response; setMessages((current) => [...current, { id: crypto.randomUUID(), role: "user", text: message, createdAt: new Date().toISOString() }, { id: crypto.randomUUID(), role: "assistant", text: result.text, card: result.cards, createdAt: new Date().toISOString() }]); setCards((current) => [...current, ...(result.cards as CardData[])]); } catch (reason) { setError(reason instanceof Error ? reason.message : "消息没有送达"); } finally { setBusy(false); } };
  const confirmPet = async (card: CardData) => { if (!conversationId || card.kind !== "PET_PROFILE_CONFIRM") return; const data = card.data; setBusy(true); try { const response = await fetch(`/api/conversations/${conversationId}/confirm-pet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ draftId: data.draftId, draftRevision: data.revision }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "宠物档案没有保存"); setCards((current) => current.filter((item) => item.id !== card.id)); } catch (reason) { setError(reason instanceof Error ? reason.message : "宠物档案没有保存"); } finally { setBusy(false); } };
  const confirmRequest = async () => { if (!conversationId || busy) return; setBusy(true); try { const response = await fetch("/api/orders/from-conversation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error?.message ?? "需求还不能建单"); router.push(`/orders/${body.data.order.id}`); } catch (reason) { setError(reason instanceof Error ? reason.message : "需求还不能建单"); } finally { setBusy(false); } };
  const rendered = useMemo(() => messages.filter((item) => item.role !== "system"), [messages]);
  if (status === "loading") return <LoadingState title="正在打开和小栖的对话" />;
  if (status === "error") return <ErrorState title={error || "对话暂时打不开"} />;
  return <div className="stack"><Card><p className="muted">没有模型密钥时使用 fake 模式；小栖只整理草稿，不会替你确认。</p><div className="conversation-list" aria-live="polite">{rendered.length ? rendered.map((message) => <div className={`conversation-message ${message.role}`} key={message.id}><span>{message.text}</span></div>) : <p className="muted">例如：我有两只猫，小雪怕生，需要下周一上门喂食。</p>}</div><div className="form-stack" style={{ marginTop: 16 }}><textarea className="ui-input" rows={3} value={text} onChange={(event) => setText(event.target.value)} placeholder="说说宠物和这次照护需求" onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} /><Button onClick={() => void send()} disabled={busy || !text.trim()}>{busy ? "正在整理" : "发送"}</Button></div></Card>{error && <StatusCard type="error" title="这一步没有完成" description={error} />}{cards.map((card) => <Card key={card.id}><div className="section-heading"><h2>{card.kind === "PET_PROFILE_CONFIRM" ? "宠物档案草稿" : card.kind === "REQUEST_CONFIRM" ? "照护需求草稿" : card.kind}</h2><span className="tag tag-soft">{card.mode === "fake" ? "fake 草稿" : "模型草稿"}</span></div><div className="stack" style={{ marginTop: 12 }}>{fields(card.data).map((line) => <p className="muted" key={line}>{line}</p>)}</div>{card.kind === "PET_PROFILE_CONFIRM" && <Button variant="secondary" onClick={() => void confirmPet(card)} disabled={busy}>确认这只宠物</Button>}{card.kind === "REQUEST_CONFIRM" && <Button onClick={() => void confirmRequest()} disabled={busy}>确认需求并建单</Button>}</Card>)}</div>;
}
