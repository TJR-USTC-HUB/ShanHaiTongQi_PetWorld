"use client";

import { useAdminCollection } from "./useAdminCollection";
import { AdminPager, useAdminPage } from "./AdminPager";

import { useState } from "react";
import { adminRequest, displayDate, writeRequest } from "@/components/admin/client";

type Source = { tier: "VET" | "REFERENCE"; title: string; url?: string; section?: string; accessed: string };
type Card = { id: string; library: string; status: "draft" | "reviewed" | "retired"; species: string[]; entities: string[]; item: string; level: Level; reason: string; observe?: string[]; redFlags?: string[]; poison?: boolean; lead?: string; sources: Source[]; reviewer: string | null; reviewedAt: string | null; version: number };
type Level = "danger" | "caution" | "emergency" | "vet_soon" | "routine";
const LEVELS: Record<Level, string> = { danger: "危险", caution: "注意", emergency: "立即就医", vet_soon: "尽快就医", routine: "观察记录" };
type CardRow = { card: Card; origin: "SEED" | "SIGNAL" | "VET"; updatedAt: string };
type Signal = { id: string; type: string; status: string; text: string; hits: number; cardId: string | null; updatedAt: string };
type Answer = { id: string; feature: string; input: { message?: string; species?: string[] }; output: string; cardIds: string[]; status: string; correctedText: string | null; createdAt: string };

const KINDS: Record<string, string> = { any: "所有宠物", cat: "猫", dog: "狗", bird: "鸟", fish: "鱼", small: "兔鼠等小宠", reptile: "爬宠", other: "其他" };
const SIGNALS: Record<string, string> = { OWNER_REJECT: "主人不通过的理由", UNCOVERED_HAZARD: "知识缺口（模型报出、知识库没有）", UNCOVERED_SYMPTOM: "症状知识缺口（没有对应的症状卡片）", MODEL_MISSED_DANGER: "模型漏报、卡片补上", EVAL_FAILURE: "评测失败" };
const STATUS: Record<Card["status"], string> = { draft: "待审核", reviewed: "已审核", retired: "已下线" };
const ORIGIN: Record<CardRow["origin"], string> = { SEED: "种子", SIGNAL: "信号起草", VET: "兽医新写" };
const list = (text: string) => text.split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean);
const lines = (text: string) => text.split(/\n+/).map((item) => item.trim()).filter(Boolean);
const today = () => new Date().toISOString().slice(0, 10);

function CardEditor({ initial, isNew, busy, onSubmit, onCancel }: { initial?: Card; isNew?: boolean; busy: boolean; onSubmit: (card: Record<string, unknown>, note: string) => void; onCancel: () => void }) {
  const [id, setId] = useState(initial?.id ?? "A-");
  const [item, setItem] = useState(initial?.item ?? "");
  const [level, setLevel] = useState<Level>(initial?.level ?? "caution");
  const [observe, setObserve] = useState((initial?.observe ?? []).join("\n"));
  const [redFlags, setRedFlags] = useState((initial?.redFlags ?? []).join("\n"));
  const symptom = (isNew ? id.trim().slice(0, 1) : initial?.library) === "C";
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [species, setSpecies] = useState((initial?.species ?? ["any"]).join("，"));
  const [entities, setEntities] = useState((initial?.entities ?? []).join("，"));
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [vetSource, setVetSource] = useState(true);
  const [note, setNote] = useState("");
  function submit() {
    const sources: Source[] = [...(initial?.sources ?? [])];
    if (sourceTitle.trim()) sources.push({ tier: vetSource ? "VET" : "REFERENCE", title: sourceTitle.trim(), ...(sourceUrl.trim() ? { url: sourceUrl.trim() } : {}), accessed: today() });
    onSubmit({ ...(isNew ? { id: id.trim(), library: id.trim().slice(0, 1) } : {}), item: item.trim(), level, reason: reason.trim(), species: list(species), entities: list(entities), sources, ...(symptom ? { observe: lines(observe), redFlags: lines(redFlags) } : {}) }, note);
  }
  return <div className="admin-form" style={{ marginTop: 10 }}>
    {isNew && <label className="admin-field">卡片 id（饮食禁忌 A- 开头，症状观察 C- 开头；小写字母数字和横线）<input value={id} onChange={(event) => setId(event.target.value)} /></label>}
    <label className="admin-field">对象（分组名）<input value={item} onChange={(event) => setItem(event.target.value)} /></label>
    <label className="admin-field">等级<select value={level} onChange={(event) => setLevel(event.target.value as Level)}>{symptom
      ? <><option value="emergency">立即就医</option><option value="vet_soon">尽快就医</option><option value="routine">观察记录</option></>
      : <><option value="danger">危险（中毒或致命）</option><option value="caution">注意（不适合但不致命）</option></>}</select></label>
    <label className="admin-field">{symptom ? "为什么要关注（一句话，48 字以内；不说病名、不写用药）" : "危害和原因（一句话，48 字以内；不写剂量、不做诊断）"}<textarea className="admin-textarea" value={reason} maxLength={48} onChange={(event) => setReason(event.target.value)} /></label>
    {symptom && <label className="admin-field">上门观察事项（每行一条，1–4 条）<textarea className="admin-textarea" value={observe} onChange={(event) => setObserve(event.target.value)} /></label>}
    {symptom && <label className="admin-field">必须立即就医的信号（每行一条，1–3 条）<textarea className="admin-textarea" value={redFlags} onChange={(event) => setRedFlags(event.target.value)} /></label>}
    <label className="admin-field">适用物种（any/cat/dog/bird/fish/small/reptile/other，用逗号分隔）<input value={species} onChange={(event) => setSpecies(event.target.value)} /></label>
    <label className="admin-field">检索词和别名（逗号分隔）<input value={entities} onChange={(event) => setEntities(event.target.value)} /></label>
    <label className="admin-field">补充出处（标题）<input value={sourceTitle} onChange={(event) => setSourceTitle(event.target.value)} placeholder="例如：执业兽医审核意见 / Merck 兽医手册某章节" /></label>
    <label className="admin-field">出处链接（可选）<input value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)} /></label>
    <label className="admin-checks"><input type="checkbox" checked={vetSource} onChange={(event) => setVetSource(event.target.checked)} /> 这条出处是兽医本人的意见</label>
    <label className="admin-field">审核备注（可选）<input value={note} onChange={(event) => setNote(event.target.value)} /></label>
    <div className="admin-actions"><button className="admin-button" type="button" disabled={busy} onClick={submit}>{isNew ? "保存并生效" : "改写后通过"}</button><button className="admin-link-button" type="button" onClick={onCancel}>取消</button></div>
  </div>;
}

function CardsTab() {
  const [status, setStatus] = useState("");
  const [library, setLibrary] = useState("");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { rows, error: listError, loading, refresh: load } = useAdminCollection<CardRow>(`/api/admin/knowledge/cards?${new URLSearchParams({ ...(library ? { library } : {}), ...(status ? { status } : {}), ...(q ? { q } : {}) })}`, "cards");
  async function act(url: string, body: unknown) {
    setBusy(true); setError("");
    try { await adminRequest(url, writeRequest(body)); setEditing(null); load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "操作失败"); }
    finally { setBusy(false); }
  }
  const [ascending, setAscending] = useState(false);
  const { page, setPage, items, pageSize, setPageSize } = useAdminPage(rows, JSON.stringify([status, library, q, ascending]),
    (a, b) => (ascending ? -1 : 1) * b.updatedAt.localeCompare(a.updatedAt));
  return <section className="admin-panel" data-testid="knowledge-cards">
    <div className="admin-toolbar">
      <select value={library} onChange={(event) => setLibrary(event.target.value)} aria-label="按知识库筛选"><option value="">全部知识库</option><option value="A">饮食禁忌与毒物</option><option value="C">症状观察与就医信号</option></select>
      <select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="按状态筛选"><option value="">全部状态</option><option value="DRAFT">待审核</option><option value="REVIEWED">已审核</option><option value="RETIRED">已下线</option></select>
      <input value={q} onChange={(event) => setQ(event.target.value)} placeholder="搜索对象、检索词或原因" aria-label="搜索卡片" />
      <button className="admin-button" type="button" onClick={() => setEditing("__new__")}>新写卡片</button>
    </div>
    <div className="admin-toolbar">
      <button className="admin-button" type="button" onClick={() => setAscending(!ascending)}>更新时间{ascending ? " ↑ 升序" : " ↓ 降序"}</button>
      <button className="admin-button" type="button" onClick={() => { setStatus(""); setLibrary(""); setQ(""); load(); }}>重置筛选</button>
      <button className="admin-button" type="button" onClick={load}>刷新</button>
    </div>
    {(error || listError) && <p className="admin-alert error" role="alert">{error || listError}</p>}
    {editing === "__new__" && <CardEditor isNew busy={busy} onCancel={() => setEditing(null)} onSubmit={(card, note) => void act("/api/admin/knowledge/cards", { card, note })} />}
    <p className="admin-muted">接口返回 {rows.length} 张。“待审核”的种子卡片已经在用（与原来的规则一致），但回复里不显示依据；兽医审核通过后才显示“依据：…（兽医审核）”。通过前至少要有一个出处。</p>
    <div className="admin-knowledge-grid">{items.map(({ card, origin, updatedAt }) => <article className={`admin-knowledge-card risk-${card.level}`} key={card.id}>
      <div className="admin-panel-heading"><div><p className="admin-eyebrow">{card.id} · v{card.version} · {ORIGIN[origin]} · 更新于 {displayDate(updatedAt)}</p><h3>{card.library === "C" ? "症状 · " : ""}{card.item} <span className={`admin-badge ${card.level === "danger" || card.level === "emergency" ? "danger" : card.level === "routine" ? "trust" : "attention"}`}>{LEVELS[card.level]}</span> <span className={`admin-badge${card.status === "reviewed" ? " trust" : ""}`}>{STATUS[card.status]}</span></h3></div></div>
      <p>{card.reason}</p>
      {card.observe?.length ? <p className="admin-muted">上门观察：{card.observe.join("；")}</p> : null}
      {card.redFlags?.length ? <p className="admin-muted">立即就医信号：{card.redFlags.join("；")}</p> : null}
      <div className="admin-knowledge-species">{card.species.map((kind) => <span className="admin-badge trust" key={kind}>{KINDS[kind] ?? kind}</span>)}</div>
      <p className="admin-muted">检索词：{card.entities.join("、")}{card.poison ? "；毒物（会追问是不是兽医开的药）" : ""}</p>
      <p className="admin-muted">出处：{card.sources.length ? card.sources.map((source, index) => <span key={index}>{index ? "；" : ""}{source.tier === "VET" ? "兽医意见 · " : ""}{source.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a> : source.title}</span>) : "暂无（需要补充后才能通过）"}{card.reviewer ? ` · 审核人 ${card.reviewer}（${card.reviewedAt}）` : ""}</p>
      {editing === card.id ? <CardEditor initial={card} busy={busy} onCancel={() => setEditing(null)} onSubmit={(next, note) => void act(`/api/admin/knowledge/cards/${card.id}`, { decision: "REVISE", card: next, note })} />
        : <div className="admin-actions">
          {card.status !== "reviewed" && <button className="admin-button" type="button" disabled={busy || !card.sources.length} onClick={() => void act(`/api/admin/knowledge/cards/${card.id}`, { decision: "APPROVE" })}>通过</button>}
          <button className="admin-button" type="button" disabled={busy} onClick={() => setEditing(card.id)}>改写</button>
          {card.status !== "retired" && <button className="admin-link-button" type="button" disabled={busy} onClick={() => void act(`/api/admin/knowledge/cards/${card.id}`, { decision: "RETIRE" })}>下线</button>}
        </div>}
    </article>)}</div>
    <AdminPager total={rows.length} page={page} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} disabled={busy || loading} totalLabel="接口返回" />
  </section>;
}

function SignalsTab() {
  const [status, setStatus] = useState("NEW");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { rows, error: listError, loading, refresh: load } = useAdminCollection<Signal>(`/api/admin/knowledge/signals?status=${status}`, "signals");
  async function act(id: string, action: "DRAFT" | "DISMISS") {
    setBusy(true); setMessage("");
    try { const result = await adminRequest<{ card?: Card; mode?: string }>(`/api/admin/knowledge/signals/${id}`, writeRequest({ action })); setMessage(result.card ? `已起草卡片 ${result.card.id}（${result.mode === "real" ? "模型起草" : "模板起草"}），请到“知识卡片”里审核` : "已忽略"); load(); }
    catch (reason) { setMessage(reason instanceof Error ? reason.message : "操作失败"); }
    finally { setBusy(false); }
  }
  const [ascending, setAscending] = useState(false);
  const { page, setPage, items, pageSize, setPageSize } = useAdminPage(rows, JSON.stringify([status, ascending]),
    (a, b) => (ascending ? -1 : 1) * (b.hits - a.hits || b.updatedAt.localeCompare(a.updatedAt)));
  return <section className="admin-panel" data-testid="knowledge-signals">
    <div className="admin-toolbar"><select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="按状态筛选"><option value="NEW">待处理</option><option value="DRAFTED">已起草</option><option value="DISMISSED">已忽略</option></select></div>
    <div className="admin-toolbar">
      <button className="admin-button" type="button" onClick={() => setAscending(!ascending)}>出现次数{ascending ? " ↑ 升序" : " ↓ 降序"}</button>
      <button className="admin-button" type="button" onClick={() => { setStatus("NEW"); load(); }}>重置筛选</button>
      <button className="admin-button" type="button" onClick={load}>刷新</button>
    </div>
    <p className="admin-muted">信号来自：主人点“不通过”时写的理由、模型报出但知识库里没有的风险、模型漏掉而由卡片补上的危险提醒、评测失败的题目。起草出的卡片是草稿，兽医审核通过才生效。</p>
    {listError && <p className="admin-alert error" role="alert">{listError}</p>}
    {message && <p className="admin-alert" role="status">{message}</p>}
    {!rows.length && <p className="admin-empty">暂无信号</p>}
    <div className="admin-knowledge-grid">{items.map((signal) => <article className={`admin-knowledge-card ${signal.type === "MODEL_MISSED_DANGER" ? "risk-danger" : signal.status === "NEW" ? "risk-caution" : "risk-reviewed"}`} key={signal.id}>
      <p className="admin-eyebrow">{signal.id} · {SIGNALS[signal.type] ?? signal.type} · 出现 {signal.hits} 次 · {displayDate(signal.updatedAt)}{signal.cardId ? ` · 卡片 ${signal.cardId}` : ""}</p>
      <h3>{SIGNALS[signal.type] ?? signal.type}</h3><span className="admin-badge">{signal.status === "NEW" ? "待处理" : signal.status === "DRAFTED" ? "已起草" : "已忽略"}</span><p>{signal.text}</p>
      {signal.status === "NEW" && <div className="admin-actions">{signal.type !== "MODEL_MISSED_DANGER" && <button className="admin-button" type="button" disabled={busy} onClick={() => void act(signal.id, "DRAFT")}>起草卡片</button>}<button className="admin-link-button" type="button" disabled={busy} onClick={() => void act(signal.id, "DISMISS")}>忽略</button></div>}
    </article>)}</div>
    <AdminPager total={rows.length} page={page} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} disabled={busy || loading} totalLabel="接口返回" />
  </section>;
}

function AnswersTab() {
  const [editing, setEditing] = useState<string | null>(null);
  const [status, setStatus] = useState("PENDING");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { rows, error: listError, loading, refresh: load } = useAdminCollection<Answer>(`/api/admin/knowledge/answers?status=${status}`, "answers");
  async function act(id: string, decision: "APPROVE" | "CORRECT" | "DISCARD") {
    setBusy(true); setError("");
    try { await adminRequest(`/api/admin/knowledge/answers/${id}`, writeRequest({ decision, ...(decision === "CORRECT" ? { correctedText: drafts[id] ?? "" } : {}) })); setEditing(null); load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "操作失败"); }
    finally { setBusy(false); }
  }
  const [ascending, setAscending] = useState(false);
  const { page, setPage, items, pageSize, setPageSize } = useAdminPage(rows, JSON.stringify([status, ascending]),
    (a, b) => (ascending ? -1 : 1) * b.createdAt.localeCompare(a.createdAt));
  return <section className="admin-panel" data-testid="knowledge-answers">
    <div className="admin-toolbar"><select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="按状态筛选"><option value="PENDING">待审核</option><option value="APPROVED">已通过</option><option value="CORRECTED">已改写</option><option value="DISCARDED">已丢弃</option></select></div>
    <div className="admin-toolbar">
      <button className="admin-button" type="button" onClick={() => setAscending(!ascending)}>创建时间{ascending ? " ↑ 升序" : " ↓ 降序"}</button>
      <button className="admin-button" type="button" onClick={() => { setStatus("PENDING"); load(); }}>重置筛选</button>
      <button className="admin-button" type="button" onClick={load}>刷新</button>
    </div>
    <p className="admin-muted">这里是模型实际给主人的安全提醒和观察规划。通过的回答进入训练集（SFT）；改写的回答进入训练集，原回答和改写版还组成一组偏好数据（DPO）。改写同样不能写剂量、诊断或用药建议。</p>
    {(error || listError) && <p className="admin-alert error" role="alert">{error || listError}</p>}
    {!rows.length && <p className="admin-empty">暂无回答</p>}
    <div className="admin-knowledge-grid">{items.map((answer) => <article className={`admin-knowledge-card ${answer.status === "PENDING" ? "risk-caution" : "risk-reviewed"}`} key={answer.id}>
      <p className="admin-eyebrow">{answer.id} · {answer.feature === "health_plan" ? "观察规划" : "安全提醒"} · {displayDate(answer.createdAt)}{answer.cardIds.length ? ` · 参考卡片 ${answer.cardIds.join("、")}` : " · 没有参考卡片"}</p>
      <h3>{answer.feature === "health_plan" ? "观察规划" : "安全提醒"}</h3><span className="admin-badge">{{ PENDING: "待审核", APPROVED: "已通过", CORRECTED: "已改写", DISCARDED: "已丢弃" }[answer.status] ?? answer.status}</span><div className="admin-knowledge-species">{answer.input.species?.map((kind) => <span className="admin-badge trust" key={kind}>{KINDS[kind] ?? kind}</span>)}</div>
      <p><b>主人：</b>{answer.input.message}{answer.input.species?.length ? `（${answer.input.species.join("、")}）` : ""}</p>
      <p style={{ whiteSpace: "pre-wrap" }}><b>模型：</b>{answer.output}</p>
      {answer.correctedText && <p style={{ whiteSpace: "pre-wrap" }}><b>兽医改写：</b>{answer.correctedText}</p>}
      {answer.status === "PENDING" && <>
        {editing === answer.id && <label className="admin-field">改写回答<textarea className="admin-textarea" aria-label="改写内容" placeholder="在这里写兽医认可的回答" value={drafts[answer.id] ?? ""} onChange={(event) => setDrafts({ ...drafts, [answer.id]: event.target.value })} /></label>}
        <div className="admin-actions"><button className="admin-button" type="button" disabled={busy} onClick={() => void act(answer.id, "APPROVE")}>通过</button>{editing === answer.id ? <><button className="admin-button" type="button" disabled={busy || (drafts[answer.id] ?? "").trim().length < 4} onClick={() => void act(answer.id, "CORRECT")}>按改写保存</button><button className="admin-link-button" type="button" disabled={busy} onClick={() => setEditing(null)}>取消</button></> : <button className="admin-button" type="button" disabled={busy} onClick={() => setEditing(answer.id)}>改写</button>}<button className="admin-link-button" type="button" disabled={busy} onClick={() => void act(answer.id, "DISCARD")}>下线</button></div>
      </>}
    </article>)}</div>
    <AdminPager total={rows.length} page={page} onPageChange={setPage} pageSize={pageSize} onPageSizeChange={setPageSize} disabled={busy || loading} totalLabel="接口返回" />
  </section>;
}

export function AdminKnowledge() {
  const [tab, setTab] = useState<"cards" | "signals" | "answers">("cards");
  return <div data-testid="admin-knowledge">
    <div className="admin-tabs" role="tablist">{([["cards", "知识卡片"], ["signals", "待处理信号"], ["answers", "回答审核"]] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} className={`admin-tab${tab === key ? " active" : ""}`} onClick={() => setTab(key)}>{label}</button>)}</div>
    {tab === "cards" ? <CardsTab /> : tab === "signals" ? <SignalsTab /> : <AnswersTab />}
  </div>;
}
