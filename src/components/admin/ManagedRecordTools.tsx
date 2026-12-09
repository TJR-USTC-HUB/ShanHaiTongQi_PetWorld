"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRequest } from "./client";

type LinkDirection = "incoming" | "outgoing";

interface RecordLinkRecord {
  id: string;
  title: string;
}

interface RecordLinkGroup {
  direction: LinkDirection;
  relationLabel: string;
  resource: string;
  label: string;
  count: number;
  records: RecordLinkRecord[];
  hasMore: boolean;
}

interface ManagedRecordLinks {
  resource: string;
  id: string;
  links: RecordLinkGroup[];
}

const LINK_PAGE_SIZE = 10;

const DIRECTION_TEXT: Record<LinkDirection, string> = {
  outgoing: "引用",
  incoming: "被引用",
};

function groupKey(group: RecordLinkGroup): string {
  // The same related resource can appear through multiple FKs, so the
  // relationLabel (and label) must be part of the identity.
  return `${group.direction}:${group.resource}:${group.relationLabel}:${group.label}`;
}

function errorMessage(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

interface GroupState {
  group: RecordLinkGroup;
  loading: boolean;
  error: string;
}

export function ManagedRecordRelations({
  resource,
  recordId,
  onNavigate,
}: {
  resource: string;
  recordId: string;
  onNavigate: (targetResource: string, id: string) => void;
}) {
  const [groups, setGroups] = useState<GroupState[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const seqRef = useRef(0);
  const controllers = useRef(new Set<AbortController>());

  const abortAll = useCallback(() => {
    seqRef.current += 1;
    for (const controller of controllers.current) controller.abort();
    controllers.current.clear();
  }, []);

  useEffect(() => {
    if (!resource || !recordId) {
      abortAll();
      setGroups([]);
      setError("");
      setLoading(false);
      return;
    }
    abortAll();
    const seq = seqRef.current;
    const controller = new AbortController();
    const activeControllers = controllers.current;
    activeControllers.add(controller);
    setGroups([]);
    setError("");
    setLoading(true);
    const url = `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/links`;
    adminRequest<ManagedRecordLinks>(url, { signal: controller.signal })
      .then((data) => {
        if (seq !== seqRef.current) return;
        setGroups(
          data.links.map((group) => ({ group, loading: false, error: "" })),
        );
      })
      .catch((reason: unknown) => {
        if (seq !== seqRef.current) return;
        if (controller.signal.aborted) return;
        setError(errorMessage(reason, "加载关联记录失败"));
      })
      .finally(() => {
        if (seq !== seqRef.current) return;
        setLoading(false);
        controllers.current.delete(controller);
      });
    return () => {
      controller.abort();
      activeControllers.delete(controller);
    };
  }, [resource, recordId, refreshNonce, abortAll]);

  const loadMore = useCallback(
    (key: string) => {
      const current = groups.find((entry) => groupKey(entry.group) === key);
      if (!current || current.loading) return;
      const seq = seqRef.current;
      const nextPage = Math.floor(current.group.records.length / LINK_PAGE_SIZE) + 1;
      const controller = new AbortController();
      controllers.current.add(controller);
      setGroups((prev) =>
        prev.map((entry) =>
          groupKey(entry.group) === key ? { ...entry, loading: true, error: "" } : entry,
        ),
      );
      const params = new URLSearchParams();
      params.set("linkedResource", current.group.resource);
      params.set("direction", current.group.direction);
      params.set("page", String(nextPage));
      params.set("pageSize", String(LINK_PAGE_SIZE));
      const url = `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/links?${params.toString()}`;
      adminRequest<ManagedRecordLinks>(url, { signal: controller.signal })
        .then((data) => {
          if (seq !== seqRef.current) return;
          const match = data.links.find(
            (group) =>
              group.direction === current.group.direction &&
              group.resource === current.group.resource &&
              group.relationLabel === current.group.relationLabel &&
              group.label === current.group.label,
          );
          if (!match) {
            setGroups((prev) =>
              prev.map((entry) =>
                groupKey(entry.group) === key
                  ? { ...entry, loading: false, group: { ...entry.group, hasMore: false } }
                  : entry,
              ),
            );
            return;
          }
          setGroups((prev) =>
            prev.map((entry) => {
              if (groupKey(entry.group) !== key) return entry;
              const seen = new Set(entry.group.records.map((rec) => rec.id));
              const merged = [...entry.group.records];
              for (const rec of match.records) {
                if (seen.has(rec.id)) continue;
                merged.push(rec);
                seen.add(rec.id);
              }
              return {
                loading: false,
                error: "",
                group: { ...entry.group, records: merged, count: match.count, hasMore: match.hasMore },
              };
            }),
          );
        })
        .catch((reason: unknown) => {
          if (seq !== seqRef.current) return;
          if (controller.signal.aborted) return;
          setGroups((prev) =>
            prev.map((entry) =>
              groupKey(entry.group) === key
                ? { ...entry, loading: false, error: errorMessage(reason, "加载更多关联失败") }
                : entry,
            ),
          );
        })
        .finally(() => {
          controllers.current.delete(controller);
        });
    },
    [groups, resource, recordId],
  );

  if (!resource || !recordId) {
    return <p className="admin-empty">请选择记录后查看关联</p>;
  }

  return (
    <section className="admin-section">
      <div className="admin-panel-heading">
        <h3>关联记录</h3>
        <button
          type="button"
          className="admin-button"
          disabled={loading}
          onClick={() => setRefreshNonce((n) => n + 1)}
        >
          刷新
        </button>
      </div>
      {loading && <p className="admin-empty" role="status">正在加载关联记录…</p>}
      {!loading && error && (
        <div className="admin-actions" style={{ padding: 0 }}>
          <p className="admin-alert error" role="alert">{error}</p>
          <button type="button" className="admin-button" onClick={() => setRefreshNonce((n) => n + 1)}>
            重试
          </button>
        </div>
      )}
      {!loading && !error && groups.length === 0 && <p className="admin-empty">暂无关联记录</p>}
      {!error && groups.length > 0 && (
        <div className="admin-workspace-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>
          {groups.map((entry) => {
            const key = groupKey(entry.group);
            return (
              <div key={key} className="admin-section" style={{ margin: 0 }}>
                <div className="admin-panel-heading" style={{ marginBottom: 8 }}>
                  <h4 style={{ margin: 0 }}>
                    {entry.group.relationLabel}
                    <span className="admin-muted"> · {entry.group.label}（{entry.group.count}）</span>
                  </h4>
                  <span className="admin-badge">{DIRECTION_TEXT[entry.group.direction]}</span>
                </div>
                {entry.group.records.length === 0 && <p className="admin-muted">本组暂无记录</p>}
                <ul className="admin-finding-list" style={{ margin: 0 }}>
                  {entry.group.records.map((rec) => (
                    <li key={rec.id}>
                      <button
                        type="button"
                        className="admin-button"
                        style={{ width: "100%", textAlign: "left" }}
                        onClick={() => onNavigate(entry.group.resource, rec.id)}
                      >
                        {rec.title || rec.id}
                      </button>
                    </li>
                  ))}
                </ul>
                {entry.loading && <p className="admin-muted" role="status">正在加载更多…</p>}
                {entry.error && <p className="admin-alert error" role="alert">{entry.error}</p>}
                {entry.group.hasMore && (
                  <button
                    type="button"
                    className="admin-button"
                    style={{ marginTop: 8 }}
                    disabled={entry.loading}
                    onClick={() => loadMore(key)}
                  >
                    加载更多
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

type PreviewKind = "image" | "video" | "audio" | "pdf" | "none";

function previewKind(mime: string): PreviewKind {
  const lower = mime.toLowerCase();
  if (lower.startsWith("image/")) return "image";
  if (lower.startsWith("video/")) return "video";
  if (lower.startsWith("audio/")) return "audio";
  if (lower === "application/pdf") return "pdf";
  return "none";
}

const SUPPORTED_FILE_RESOURCES = new Set(["media", "provider-documents", "pocket-assets", "evidences"]);

function fileLabels(resource: string): { preview: string; original: string } {
  if (resource === "evidences") return { preview: "下载文件", original: "下载原始证据" };
  if (resource === "provider-documents") return { preview: "下载服务者材料", original: "下载原始材料" };
  if (resource === "pocket-assets") return { preview: "下载文件", original: "下载原始资产" };
  return { preview: "下载文件", original: "下载原文件" };
}

interface FileState {
  kind: PreviewKind;
  mimeType: string;
  previewUrl: string;
  originalUrl: string;
}

export function ManagedFileViewer({ resource, recordId }: { resource: string; recordId: string }) {
  const [file, setFile] = useState<FileState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [mediaError, setMediaError] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const seqRef = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const supported = SUPPORTED_FILE_RESOURCES.has(resource);

  useEffect(() => {
    seqRef.current += 1;
    const seq = seqRef.current;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setFile(null);
    setError("");
    setMediaError("");
    setLoading(false);

    if (!supported || !resource || !recordId) return;

    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    const previewUrl = `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(recordId)}/file`;
    const originalUrl = `${previewUrl}?variant=original&download=1`; // forces attachment download, not inline view

    fetch(previewUrl, {
      method: "HEAD",
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => {
        if (seq !== seqRef.current) return;
        if (response.status === 401 || response.status === 403) {
          throw new Error("没有权限读取该文件");
        }
        if (response.status === 404) {
          throw new Error("文件不存在或已被移除");
        }
        if (!response.ok) {
          throw new Error(`读取文件信息失败（${response.status}）`);
        }
        const mime = (response.headers.get("content-type") || "").split(";")[0]?.trim().toLowerCase() || "";
        setFile({ kind: previewKind(mime), mimeType: mime, previewUrl, originalUrl });
      })
      .catch((reason: unknown) => {
        if (seq !== seqRef.current) return;
        if (controller.signal.aborted) return;
        setError(errorMessage(reason, "读取文件信息失败，请重试"));
      })
      .finally(() => {
        if (seq !== seqRef.current) return;
        setLoading(false);
      });

    return () => controller.abort();
  }, [resource, recordId, supported, refreshNonce]);

  // Non-file entities render nothing: the file panel must not appear on
  // every other resource's detail view.
  if (!supported) return null;

  if (!resource || !recordId) {
    return (
      <section className="admin-section">
        <h3>文件</h3>
        <p className="admin-empty">请选择记录后查看文件</p>
      </section>
    );
  }

  const labels = fileLabels(resource);

  return (
    <section className="admin-section">
      <div className="admin-panel-heading">
        <h3>文件</h3>
        <button
          type="button"
          className="admin-button"
          disabled={loading}
          onClick={() => setRefreshNonce((n) => n + 1)}
        >
          刷新
        </button>
      </div>
      {loading && <p className="admin-empty" role="status">正在读取文件信息…</p>}
      {!loading && error && (
        <div className="admin-actions" style={{ padding: 0 }}>
          <p className="admin-alert error" role="alert">{error}</p>
          <button type="button" className="admin-button" onClick={() => setRefreshNonce((n) => n + 1)}>
            重试
          </button>
        </div>
      )}
      {!loading && !error && file && (
        <div>
          <p className="admin-muted">类型：{file.mimeType || "未知"}</p>
          {mediaError && <p className="admin-alert error" role="alert">{mediaError}</p>}
          {/* Private same-origin authenticated bytes must bypass the public image optimizer. */}
          {file.kind === "image" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={file.previewUrl}
              alt="文件预览"
              style={{ maxHeight: 300, maxWidth: "100%", objectFit: "contain", display: "block", marginBottom: 8 }}
              onError={() => setMediaError("图片预览失败，可尝试下载原文件")}
            />
          )}
          {file.kind === "video" && (
            <video
              src={file.previewUrl}
              controls
              preload="metadata"
              style={{ maxHeight: 300, maxWidth: "100%", display: "block", marginBottom: 8 }}
              onError={() => setMediaError("视频预览失败，可尝试下载原文件")}
            />
          )}
          {file.kind === "audio" && (
            <audio
              src={file.previewUrl}
              controls
              preload="metadata"
              style={{ width: "100%", marginBottom: 8 }}
              onError={() => setMediaError("音频预览失败，可尝试下载原文件")}
            />
          )}
          {file.kind === "pdf" && (
            <div style={{ marginBottom: 8 }}>
              <iframe
                src={file.previewUrl}
                title="PDF 文件预览"
                style={{ width: "100%", height: 360, border: "1px solid #ddd" }}
              />
              <p className="admin-muted">
                无法在页面内预览？
                <a href={file.previewUrl} target="_blank" rel="noopener noreferrer">在新标签页打开</a>
              </p>
            </div>
          )}
          {file.kind === "none" && (
            <p className="admin-muted">该文件类型不支持在线预览，请使用下方链接下载。</p>
          )}
          <div className="admin-actions" style={{ padding: 0 }}>
            <a className="admin-button" href={`${file.previewUrl}?download=1`} target="_blank" rel="noopener noreferrer">
              {labels.preview}
            </a>
            <a className="admin-button" href={file.originalUrl} target="_blank" rel="noopener noreferrer">
              {labels.original}
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
