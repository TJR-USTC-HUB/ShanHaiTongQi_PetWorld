"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, displayDate } from "./client";

type DemoScenario =
  | "EMPTY"
  | "PROVIDER_PENDING"
  | "IN_PROGRESS"
  | "NEEDS_RESUBMISSION"
  | "VERIFIED"
  | "ACCEPTANCE_PENDING"
  | "COMPLETED"
  | "CANCELLED"
  | "AFTERSALES";

const DEMO_SCENARIOS: Array<{ value: DemoScenario; label: string }> = [
  { value: "EMPTY", label: "空白账号：无宠物与订单" },
  { value: "PROVIDER_PENDING", label: "等待宠托师接单" },
  { value: "IN_PROGRESS", label: "服务进行中（含待补证工单）" },
  { value: "NEEDS_RESUBMISSION", label: "证据不足，需重新提交" },
  { value: "VERIFIED", label: "证据已核验（样例规则，非真实视觉模型）" },
  { value: "ACCEPTANCE_PENDING", label: "服务提交，等待主人验收" },
  { value: "COMPLETED", label: "已完成：报告验收通过且模拟余额已扣款" },
  { value: "CANCELLED", label: "已取消订单" },
  { value: "AFTERSALES", label: "售后投诉：已付款订单发起投诉" },
];

interface DemoDataset {
  id: string;
  name: string;
  scenario: string;
  scenarioLabel: string;
  status: string;
  revision: number;
  initializedAt: string | null;
  createdAt: string;
  updatedAt: string;
  sample: true;
}
interface DemoPreview {
  datasetId: string;
  scenario: string;
  scenarioLabel: string;
  revision: number;
  counts: Record<string, number>;
  retainedSharedMediaKeys: string[];
  retainedPrivateStorageKeys: string[];
  sample: true;
}
interface DemoDetail { dataset: DemoDataset; preview: DemoPreview }
interface UsedPreviewBlocked { model: string; count: number; reason: string }
interface UsedPreviewResult {
  previewJobId: string;
  counts: Record<string, number>;
  blocked: UsedPreviewBlocked[];
  expiresAt: string;
  sample: true;
}
interface MutationResult {
  jobId: string;
  reused: boolean;
  datasetId: string;
  scenario: string;
  revision: number;
  sample: true;
}
interface StoredReceipt { datasetId: string; jobId: string; revision: number }

const RECEIPT_KEY = "admin-demo-console-receipts";

const COUNT_LABELS: Record<string, string> = {
  users: "用户",
  pets: "宠物",
  orders: "订单",
  careContracts: "照护协议",
  visits: "到访记录",
  tasks: "任务",
  evidences: "证据",
  verifications: "核验记录",
  reports: "报告",
  billing: "结算记录",
  orderEvents: "订单事件",
  notifications: "通知",
  walletEntries: "钱包流水",
  complaints: "投诉",
  complaintMessages: "投诉消息",
  issues: "工单",
  media: "媒体文件",
  providerProfiles: "宠托师档案",
  User: "用户", ProviderProfile: "宠托师档案", ProviderApplication: "入驻申请", ProviderDocument: "资格资料", ProviderReviewLog: "资格审核记录",
  Pet: "宠物", CareEntry: "照护观察", Reminder: "提醒", PetEvent: "宠物服务历史", Media: "媒体资料", ServiceAddress: "常用地址", Order: "订单",
  OrderViewPreference: "订单显示设置", OrderCancellationRequest: "取消申请", CareContractV13: "照护协议", VisitV13: "到访记录", TaskV13: "照护任务",
  CaptureTokenV13: "采集凭据", EvidenceV13: "履约证据", VisitTrackPointV13: "到访位置记录", IssueV13: "履约工单", OrderEventV13: "订单事件",
  ReportV13: "服务报告", BillingEntryV13: "结算记录", VerificationV13: "核验记录", NotificationV13: "业务通知", Complaint: "售后投诉", ComplaintMessage: "售后沟通",
  WalletEntry: "模拟余额流水", AgentSession: "照护会话", AgentMessage: "会话消息", AgentInteraction: "对话交互", AgentToolCall: "工具调用记录", AgentRun: "对话执行记录",
  OrderAgentContext: "订单对话上下文", Consent: "共享授权", UsageLog: "服务用量记录", KnowledgeSignal: "知识候选线索", AnswerReview: "回答复核", ConflictInbox: "冲突待办",
  PetCaretaker: "照护授权", IdempotencyRecord: "重复提交回执", PetPocketTwin: "口袋空间", PetPocketAsset: "口袋素材", PetCarePostcard: "照护明信片",
  PetMomentSticker: "名场面贴纸", PetVoiceClip: "真实原声", PetKeepsakeLetter: "纪念信件", PetPocketMessage: "陪伴对话", PetPocketJob: "素材处理任务",
};

function ScopeCounts({ counts, removing = false }: { counts: Record<string, number>; removing?: boolean }) {
  const entries = Object.entries(counts);
  const affected = entries.filter(([, count]) => count > 0);
  const empty = entries.length - affected.length;
  return <>
    {affected.length ? <ul className="admin-finding-list" style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "6px 16px", padding: "10px 0", listStyle: "none" }}>{affected.map(([bucket, count]) => <li key={bucket} style={{ overflowWrap: "anywhere" }}><strong>{countLabel(bucket).label}</strong> · {removing ? "移除 " : ""}{count} 条</li>)}</ul> : <p className="admin-muted">本次没有待处理记录。</p>}
    {empty > 0 && <p className="admin-muted">另有 {empty} 类关联对象本次无记录。</p>}
  </>;
}

function countLabel(bucket: string): { label: string; raw: string | null } {
  const known = COUNT_LABELS[bucket];
  if (known) return { label: known, raw: null };
  return { label: "关联记录", raw: bucket };
}

function blockedReason(bucket: string): { label: string; raw: string | null } {
  const known = COUNT_LABELS[bucket];
  if (known) return { label: known, raw: null };
  return { label: "关联记录", raw: bucket };
}

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function readReceipts(): Record<string, StoredReceipt> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(RECEIPT_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, StoredReceipt> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const r = value as Record<string, unknown>;
      if (typeof r.datasetId !== "string" || typeof r.jobId !== "string" || typeof r.revision !== "number") continue;
      out[key] = { datasetId: r.datasetId, jobId: r.jobId, revision: r.revision };
    }
    return out;
  } catch {
    return {};
  }
}

function writeReceipt(receipt: StoredReceipt): void {
  if (typeof window === "undefined") return;
  const all = readReceipts();
  all[receipt.datasetId] = receipt;
  try {
    window.localStorage.setItem(RECEIPT_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable; receipts are a convenience, not authoritative state */
  }
}

export function AdminDemoConsole() {
  const [datasets, setDatasets] = useState<DemoDataset[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [pending, setPending] = useState(false);

  const [name, setName] = useState("");
  const [scenario, setScenario] = useState<DemoScenario>("EMPTY");

  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<DemoDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  const [resetPreview, setResetPreview] = useState<DemoPreview | null>(null);
  const [resetScenario, setResetScenario] = useState<DemoScenario>("EMPTY");
  const [restoreReceipt, setRestoreReceipt] = useState<StoredReceipt | null>(null);
  const [showBlocked, setShowBlocked] = useState("");
  const [usedPreview, setUsedPreview] = useState<UsedPreviewResult | null>(null);
  const [usedPreviewError, setUsedPreviewError] = useState("");

  const listSeq = useRef(0);
  const detailSeq = useRef(0);
  const mutationRef = useRef<{ signature: string; key: string } | null>(null);

  const loadList = useCallback(async () => {
    const seq = ++listSeq.current;
    setLoading(true);
    setListError("");
    try {
      const data = await adminRequest<{ datasets: DemoDataset[] }>("/api/admin/demo-datasets");
      if (seq === listSeq.current) setDatasets(data.datasets);
    } catch (reason) {
      if (seq === listSeq.current) setListError(errorMessage(reason, "加载演示数据集失败"));
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const seq = ++detailSeq.current;
    setDetailLoading(true);
    setDetailError("");
    setDetail(null);
    try {
      const [data, recovery] = await Promise.all([
        adminRequest<DemoDetail>(`/api/admin/demo-datasets/${encodeURIComponent(id)}`),
        adminRequest<{ receipts: Array<StoredReceipt & { kind: string }> }>(`/api/admin/maintenance-receipts?datasetId=${encodeURIComponent(id)}`),
      ]);
      if (seq !== detailSeq.current) return;
      setDetail(data);
      setResetScenario(data.dataset.scenario as DemoScenario);
      const receipt = recovery.receipts.find((item) => item.kind === "DEMO_RESET" && item.datasetId === id && item.revision === data.preview.revision);
      setRestoreReceipt(receipt ? { datasetId: id, jobId: receipt.jobId, revision: receipt.revision } : null);
      setResetPreview(null);
      setShowBlocked("");
      setUsedPreview(null);
      setUsedPreviewError("");
    } catch (reason) {
      if (seq === detailSeq.current) setDetailError(errorMessage(reason, "加载数据集详情失败"));
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
    return () => {
      listSeq.current += 1;
      detailSeq.current += 1;
    };
  }, [loadList]);

  function stableKey(signature: string): string {
    const current = mutationRef.current;
    if (current && current.signature === signature) return current.key;
    const next = { signature, key: crypto.randomUUID() };
    mutationRef.current = next;
    return next.key;
  }

  async function createDataset() {
    if (name.trim().length === 0) {
      setActionError("请填写数据集名称");
      return;
    }
    setPending(true);
    setActionError("");
    setNotice("");
    const payload = { name: name.trim(), scenario };
    const requestKey = stableKey(`create:${JSON.stringify(payload)}`);
    try {
      const result = await adminRequest<{ dataset: DemoDataset }>("/api/admin/demo-datasets", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, requestKey }),
      });
      mutationRef.current = null;
      setNotice(`已创建演示数据集「${result.dataset.name}」`);
      setName("");
      await loadList();
      setSelectedId(result.dataset.id);
      await loadDetail(result.dataset.id);
    } catch (reason) {
      setActionError(errorMessage(reason, "创建演示数据集失败"));
    } finally {
      setPending(false);
    }
  }

  function selectDataset(id: string) {
    setSelectedId(id);
    setNotice("");
    setActionError("");
    setResetPreview(null);
    setUsedPreview(null);
    setUsedPreviewError("");
    void loadDetail(id);
  }

  async function analyzeUsedPreview() {
    if (!detail) return;
    setPending(true);
    setActionError("");
    setNotice("");
    setUsedPreviewError("");
    const requestKey = crypto.randomUUID();
    try {
      const result = await adminRequest<UsedPreviewResult>(
        `/api/admin/demo-datasets/${encodeURIComponent(detail.dataset.id)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "preview-used", requestKey }),
        },
      );
      setUsedPreview(result);
      setResetPreview({ ...detail.preview, counts: result.counts });
    } catch (reason) {
      setUsedPreview(null);
      setUsedPreviewError(errorMessage(reason, "分析使用后产生的数据失败"));
    } finally {
      setPending(false);
    }
  }

  function openResetPreview() {
    if (!detail) return;
    setActionError("");
    setNotice("");
    setResetPreview(detail.preview);
  }

  async function confirmReset() {
    if (!detail || !resetPreview) return;
    setPending(true);
    setActionError("");
    setNotice("");
    setShowBlocked("");
    if (usedPreview && usedPreview.blocked.length > 0) {
      setActionError("存在其他账号的关联记录，暂不能重置");
      setPending(false);
      return;
    }
    const previewJobId = usedPreview?.previewJobId;
    const payload = { datasetId: detail.dataset.id, scenario: resetScenario, expectedRevision: resetPreview.revision, previewJobId: previewJobId ?? null };
    const requestKey = stableKey(`reset:${JSON.stringify(payload)}`);
    try {
      const result = await adminRequest<MutationResult>(`/api/admin/demo-datasets/${encodeURIComponent(detail.dataset.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reset", scenario: resetScenario, requestKey, expectedRevision: resetPreview.revision, ...(previewJobId ? { previewJobId } : {}) }),
      });
      mutationRef.current = null;
      writeReceipt({ datasetId: result.datasetId, jobId: result.jobId, revision: result.revision });
      setRestoreReceipt({ datasetId: result.datasetId, jobId: result.jobId, revision: result.revision });
      setResetPreview(null);
      setUsedPreview(null);
      setUsedPreviewError("");
      setNotice(`已按「${scenarioLabel(resetScenario)}」重置（任务编号 ${result.jobId}）`);
      await loadList();
      await loadDetail(detail.dataset.id);
    } catch (reason) {
      const message = errorMessage(reason, "重置演示数据集失败");
      setShowBlocked(message);
      setActionError(message);
    } finally {
      setPending(false);
    }
  }

  async function confirmRestore() {
    if (!detail || !restoreReceipt) return;
    setPending(true);
    setActionError("");
    setNotice("");
    setShowBlocked("");
    const payload = { datasetId: detail.dataset.id, jobId: restoreReceipt.jobId, expectedRevision: detail.preview.revision };
    const requestKey = stableKey(`restore:${JSON.stringify(payload)}`);
    try {
      const result = await adminRequest<MutationResult>(`/api/admin/demo-datasets/${encodeURIComponent(detail.dataset.id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "restore", jobId: restoreReceipt.jobId, requestKey, expectedRevision: detail.preview.revision }),
      });
      mutationRef.current = null;
      setRestoreReceipt(null);
      try { const receipts = readReceipts(); delete receipts[detail.dataset.id]; localStorage.setItem(RECEIPT_KEY, JSON.stringify(receipts)); } catch { /* optional receipt cache */ }
      setNotice(`已从备份任务 ${result.jobId} 恢复，版本 ${result.revision}`);
      await loadList();
      await loadDetail(detail.dataset.id);
    } catch (reason) {
      const message = errorMessage(reason, "恢复演示数据集失败");
      setShowBlocked(message);
      setActionError(message);
    } finally {
      setPending(false);
    }
  }

  async function enter(role: "owner" | "sitter") {
    if (!detail) return;
    setPending(true);
    setActionError("");
    setNotice("");
    try {
      const result = await adminRequest<{ redirect: string; role: string }>(`/api/admin/demo-datasets/${encodeURIComponent(detail.dataset.id)}/enter`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role }),
      });
      setNotice(`已进入演示身份（${role === "owner" ? "主人" : "宠托师"}），正在跳转`);
      window.location.assign(result.redirect);
    } catch (reason) {
      setActionError(errorMessage(reason, "进入演示身份失败"));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="admin-workspace-grid">
      <section className="admin-panel">
        <div className="admin-panel-heading">
          <h2>新建演示数据集</h2>
          <span className="admin-badge attention">SAMPLE · 隔离数据</span>
        </div>
        {actionError && <p className="admin-alert error" role="alert">{actionError}</p>}
        {notice && <p className="admin-alert" role="status">{notice}</p>}
        <form className="admin-form" onSubmit={(event) => { event.preventDefault(); void createDataset(); }}>
          <label className="admin-field">数据集名称<input value={name} onChange={(event) => setName(event.target.value)} maxLength={40} required disabled={pending} /></label>
          <label className="admin-field">演示场景<select value={scenario} onChange={(event) => setScenario(event.target.value as DemoScenario)} disabled={pending}>{DEMO_SCENARIOS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
          <p className="admin-muted">场景均为样例数据，仅用于演示流程，不代表真实业务结果。</p>
          <div className="admin-actions"><button type="submit" className="admin-button primary" disabled={pending || loading}>{pending ? "正在提交" : "创建演示数据集"}</button></div>
        </form>
        <div className="admin-panel-heading" style={{ marginTop: 20 }}>
          <h2>我的演示数据集</h2>
          <button type="button" className="admin-button" disabled={loading} onClick={() => void loadList()}>刷新</button>
        </div>
        {listError && <p className="admin-alert error" role="alert">{listError}</p>}
        {loading && <p className="admin-empty" role="status">正在加载…</p>}
        {!loading && datasets.length === 0 && <p className="admin-empty">暂无演示数据集</p>}
        <div className="admin-list">
          {datasets.map((ds) => (
            <button type="button" key={ds.id} className={`admin-list-item${selectedId === ds.id ? " selected" : ""}`} onClick={() => selectDataset(ds.id)} style={{ textAlign: "left" }} disabled={pending}>
              <strong>{ds.name}</strong>
              <small>{ds.scenarioLabel} · 版本 {ds.revision} · {displayDate(ds.initializedAt)}</small>
            </button>
          ))}
        </div>
      </section>

      <section className="admin-panel">
        {detailLoading && <p className="admin-empty" role="status">正在加载数据集详情…</p>}
        {detailError && <p className="admin-alert error" role="alert">{detailError}</p>}
        {!detail && !detailLoading && <p className="admin-empty">选择左侧演示数据集以查看范围、重置或进入身份</p>}
        {detail && (
          <div>
            <div className="admin-panel-heading">
              <h2 style={{ overflowWrap: "anywhere" }}>{detail.dataset.name}</h2>
              <span className="admin-badge attention">SAMPLE · 样例数据</span>
            </div>
            <dl className="admin-kv">
              <dt>场景</dt><dd>{detail.dataset.scenarioLabel}</dd>
              <dt>状态</dt><dd>{({ ACTIVE: "可使用", RESETTING: "重置中", RESTORING: "恢复中", FAILED: "需处理" } as Record<string, string>)[detail.dataset.status] ?? "状态待核对"}</dd>
              <dt>版本</dt><dd>{detail.preview.revision}</dd>
              <dt>初始化时间</dt><dd>{displayDate(detail.dataset.initializedAt)}</dd>
            </dl>

            <div className="admin-section">
              <h3>重置影响范围</h3>
              <ScopeCounts counts={detail.preview.counts} />
              <p className="admin-muted">保留共享媒体键 {detail.preview.retainedSharedMediaKeys.length} 个，保留私有存储键 {detail.preview.retainedPrivateStorageKeys.length} 个（仅保留引用，不删除原始存储）。</p>
            </div>

            <div className="admin-section">
              <h3>进入演示身份</h3>
              <p className="admin-muted">身份由服务端派发，进入后将跳转到真实会话页面。</p>
              <div className="admin-actions" style={{ marginTop: 10 }}>
                <button type="button" className="admin-button trust" disabled={pending} onClick={() => void enter("owner")}>进入主人身份</button>
                <button type="button" className="admin-button" disabled={pending} onClick={() => void enter("sitter")}>进入宠托师身份</button>
              </div>
            </div>

            <div className="admin-section">
              <h3>重置数据集</h3>
              <p className="admin-muted">重置会先确认影响范围，再以选定场景重建该数据集；原数据由备份任务暂存，可用于恢复。</p>
              <label className="admin-field">重置为场景<select value={resetScenario} onChange={(event) => setResetScenario(event.target.value as DemoScenario)} disabled={pending}>{DEMO_SCENARIOS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></label>
              <div className="admin-actions" style={{ marginTop: 10 }}>
                <button type="button" className="admin-button" disabled={pending} onClick={openResetPreview}>预览重置影响</button>
                <button type="button" className="admin-button" disabled={pending} data-testid="demo-analyze-used" onClick={() => void analyzeUsedPreview()}>分析使用后产生的数据</button>
              </div>
              {usedPreviewError && <p className="admin-alert error" role="alert">{usedPreviewError}</p>}
              {usedPreview && <div className="admin-section"><h4>本数据集使用后的完整范围</h4><p className="admin-muted">本次分析到期时间：{displayDate(usedPreview.expiresAt)}。确认后先保存完整备份，再重建场景；不删除共享原始文件。</p>{usedPreview.blocked.map((item, index) => <p className="admin-alert error" key={`${item.model}-${index}`}>{blockedReason(item.model).label} · {item.count} 条：{item.reason}</p>)}</div>}
              {resetPreview && (
                <div className="admin-section" data-testid="demo-reset-preview">
                  <h4>影响预览（将重建为「{scenarioLabel(resetScenario)}」）</h4>
                  <ScopeCounts counts={resetPreview.counts} removing />
                  <p className="admin-muted">保留项：共享媒体键 {resetPreview.retainedSharedMediaKeys.length} 个，私有存储键 {resetPreview.retainedPrivateStorageKeys.length} 个。</p>
                  <div className="admin-actions" style={{ marginTop: 10 }}>
                    <button type="button" className="admin-button danger" data-testid="demo-reset-confirm" disabled={pending || (usedPreview?.blocked.length ?? 0) > 0} onClick={() => void confirmReset()}>{pending ? "正在重置" : "确认重置"}</button>
                    <button type="button" className="admin-button" disabled={pending} onClick={() => { setResetPreview(null); setUsedPreview(null); setUsedPreviewError(""); }}>取消</button>
                  </div>
                </div>
              )}
            </div>

            <div className="admin-section">
              <h3>从备份恢复</h3>
              <p className="admin-muted">恢复需使用本数据集最近一次重置产生的备份任务编号；系统不会下载任何私有备份内容。</p>
              {restoreReceipt
                ? <dl className="admin-kv">
                    <dt>备份任务编号</dt><dd className="admin-order-id">{restoreReceipt.jobId}</dd>
                    <dt>重置时间版本</dt><dd>{restoreReceipt.revision}</dd>
                    <dt>说明</dt><dd>使用上方编号恢复；备份内容由服务端保存，前端仅持有编号。</dd>
                  </dl>
                : <p className="admin-muted">当前数据集没有可用的重置备份记录。</p>}
              <div className="admin-actions" style={{ marginTop: 10 }}>
                <button type="button" className="admin-button" data-testid="demo-restore-confirm" disabled={pending || !restoreReceipt} onClick={() => void confirmRestore()}>{pending ? "正在恢复" : "确认恢复"}</button>
              </div>
            </div>

            {showBlocked && <p className="admin-alert error" role="alert">{showBlocked}</p>}
          </div>
        )}
      </section>
    </div>
  );
}

function scenarioLabel(value: DemoScenario): string {
  return DEMO_SCENARIOS.find((s) => s.value === value)?.label ?? value;
}
