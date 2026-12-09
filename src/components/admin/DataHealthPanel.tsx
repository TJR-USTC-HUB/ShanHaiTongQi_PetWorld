"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest, shortId } from "./client";

/**
 * Read-only client panel for the SUPER-admin data health inspector.
 *
 * Renders GET /api/admin/data-health. Never triggers a scan on mount, never
 * mutates data, and never invents counts. Live owner-filter edits invalidate
 * previous results and guard against out-of-order responses via AbortController
 * plus a monotonic request sequence.
 */

type Severity = "review" | "error";

interface Finding {
  code: string;
  severity: Severity;
  title: string;
  description: string;
  resource: string;
  recordIds: string[];
  ownerId?: string;
  count: number;
}

interface Report {
  checkedAt: string;
  scope: { ownerId?: string; limit: number; complete: boolean };
  findings: Finding[];
  counts: { byCode: Record<string, number>; affectedRecords: number; findings: number };
}

interface DataHealthPanelProps {
  onOpenRecord: (resource: string, recordId: string) => void;
}

const LIMIT = 50;
const PER_CARD_CAP = 5;

const CODE_LABELS: Record<string, string> = {
  DUPLICATE_PET: "宠物档案",
  DUPLICATE_ADDRESS: "服务地址",
  STALE_UNLINKED_SESSION: "对话会话",
  DANGLING_AVATAR: "头像媒体",
  MISSING_ACCEPTED_REPORT: "履约报告",
};

const RESOURCE_LABELS: Record<string, string> = {
  pets: "宠物",
  addresses: "服务地址",
  conversations: "对话会话",
  orders: "订单",
};

function categoryFor(finding: Finding): string {
  return CODE_LABELS[finding.code] ?? finding.code;
}

function resourceLabel(finding: Finding): string {
  return RESOURCE_LABELS[finding.resource] ?? finding.resource;
}

function severityLabel(severity: Severity): string {
  return severity === "error" ? "错误" : "复核提示";
}

function formatCheckedAt(value: string): string {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString("zh-CN", { hour12: false });
}

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

export function DataHealthPanel({ onOpenRecord }: DataHealthPanelProps) {
  const [ownerIdInput, setOwnerIdInput] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scannedOwner, setScannedOwner] = useState<string>("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  const invalidate = useCallback(() => {
    seqRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setReport(null);
    setError("");
    setLoading(false);
    setScannedOwner("");
    setExpanded({});
  }, []);

  // Any edit to the live owner filter discards prior results so stale counts
  // can never be mistaken for the current scope.
  useEffect(() => {
    return () => {
      seqRef.current += 1;
      controllerRef.current?.abort();
    };
  }, []);

  const runScan = useCallback(() => {
    const owner = ownerIdInput.trim();
    seqRef.current += 1;
    const seq = seqRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setLoading(true);
    setError("");
    setReport(null);
    setExpanded({});
    setScannedOwner(owner);

    const params = new URLSearchParams();
    if (owner) params.set("ownerId", owner);
    params.set("limit", String(LIMIT));

    adminRequest<Report>(`/api/admin/data-health?${params.toString()}`, { signal: controller.signal })
      .then((data) => {
        if (seq !== seqRef.current || controller.signal.aborted) return;
        setReport(data);
      })
      .catch((reason: unknown) => {
        if (seq !== seqRef.current || controller.signal.aborted) return;
        setError(errorMessage(reason, "扫描数据健康状态失败"));
      })
      .finally(() => {
        if (seq !== seqRef.current || controller.signal.aborted) return;
        setLoading(false);
      });
  }, [ownerIdInput]);

  function onOwnerChange(value: string) {
    setOwnerIdInput(value);
    if (report || error) invalidate();
  }

  const findings = report?.findings ?? [];
  const truncated = report ? report.scope.complete === false : false;

  return (
    <section className="admin-panel" aria-label="数据健康检查">
      <div className="admin-panel-heading">
        <h2>数据健康检查</h2>
        <span className="admin-muted">只读扫描，不会自动清理任何数据</span>
      </div>

      <div className="admin-toolbar">
        <label className="admin-field" style={{ flex: "1 1 220px" }}>
          账号 ID（可选）
          <input
            value={ownerIdInput}
            onChange={(event) => onOwnerChange(event.target.value)}
            placeholder="填写账号 ID 以缩小扫描范围"
            aria-label="账号 ID 过滤"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button
          type="button"
          className="admin-button primary"
          onClick={runScan}
          disabled={loading}
          aria-busy={loading}
        >
          {loading ? "正在扫描" : "开始扫描"}
        </button>
        {report || error ? (
          <button type="button" className="admin-button" onClick={invalidate} disabled={loading}>
            清除结果
          </button>
        ) : null}
      </div>

      <p className="admin-muted" role="status" aria-live="polite">
        {loading
          ? "正在读取数据健康报告…"
          : report
            ? `检查时间 ${formatCheckedAt(report.checkedAt)} · ${scannedOwner ? `账号范围 ${shortId(scannedOwner)}` : "全量范围"}`
            : "尚未扫描。点击“开始扫描”生成只读报告。"}
      </p>

      {error ? (
        <div role="alert" className="admin-alert error" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <span>{error}</span>
          <button type="button" className="admin-button" onClick={runScan} disabled={loading}>
            重试
          </button>
        </div>
      ) : null}

      {report && truncated ? (
        <p className="admin-alert attention" role="status">
          当前范围未全部检查，缩小账号范围后重试
        </p>
      ) : null}

      {report && findings.length === 0 ? (
        <p className="admin-empty" role="status">
          {truncated
            ? "当前范围内未发现已检查到的问题，但扫描未全部完成，不能据此判定全部正常。"
            : "未发现需要人工复核的问题。"}
        </p>
      ) : null}

      {report && findings.length > 0 ? (
        <>
          <div className="admin-panel-heading" style={{ marginTop: 12 }}>
            <h3>发现项</h3>
            <span className="admin-muted">
              共 {report.counts.findings} 组 · 涉及 {report.counts.affectedRecords} 条记录
            </span>
          </div>
          <ul className="admin-finding-list" aria-label="数据健康发现项列表">
            {findings.map((finding, index) => {
              const key = `${finding.code}-${index}`;
              const isExpanded = expanded[key] === true;
              const ids = isExpanded ? finding.recordIds : finding.recordIds.slice(0, PER_CARD_CAP);
              const hidden = Math.max(0, finding.recordIds.length - ids.length);
              return (
                <li key={key}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <span className={`admin-badge${finding.severity === "error" ? " danger" : " attention"}`}>
                      {severityLabel(finding.severity)}
                    </span>
                    <strong>{categoryFor(finding)} · {finding.title}</strong>
                    <span className="admin-muted">记录 {finding.count} 条</span>
                    {finding.ownerId ? <span className="admin-muted">账号 {shortId(finding.ownerId)}</span> : null}
                  </div>
                  <p className="admin-muted" style={{ margin: "6px 0" }}>{finding.description}</p>
                  <div className="admin-actions" style={{ flexWrap: "wrap", gap: 6 }}>
                    {ids.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="admin-button"
                        onClick={() => onOpenRecord(finding.resource, id)}
                        aria-label={`查看${resourceLabel(finding)}记录 ${shortId(id)}`}
                      >
                        查看{resourceLabel(finding)} {shortId(id)}
                      </button>
                    ))}
                  </div>
                  {hidden > 0 ? (
                    <button
                      type="button"
                      className="admin-button"
                      style={{ marginTop: 6 }}
                      onClick={() => setExpanded((prev) => ({ ...prev, [key]: true }))}
                    >
                      展开更多（还有 {hidden} 条）
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export default DataHealthPanel;
