import { adminRequest } from "./client";
import type { BatchResultSummary } from "./AdminBatchToolbar";

type DetailState = { id: string; state: { revision: number } };
type DeletePreview = {
  previewId: string;
  blocked?: unknown[];
  restricted?: unknown;
  scope?: string;
};

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

/** Sequential recoverable delete via existing PREVIEW_DELETE → EXECUTE_DELETE. */
export async function batchRecoverableDelete(
  resource: "users" | "pets" | "provider-applications",
  ids: string[],
  reason: string,
): Promise<BatchResultSummary> {
  const trimmed = reason.trim();
  const summary: BatchResultSummary = { ok: 0, failed: 0, errors: [] };

  for (const id of ids) {
    try {
      const detail = await adminRequest<DetailState>(
        `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`,
      );
      const previewKey = crypto.randomUUID();
      const preview = await adminRequest<DeletePreview>(
        `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "PREVIEW_DELETE",
            reason: trimmed,
            idempotencyKey: previewKey,
          }),
        },
      );

      if (preview.blocked && preview.blocked.length > 0) {
        summary.failed += 1;
        summary.errors.push(`${id.slice(-8)}：存在受限记录，禁止清理`);
        continue;
      }
      if (
        preview.restricted &&
        (!preview.blocked || preview.blocked.length === 0) &&
        (!preview.scope || !["orders", "conversations", "users"].includes(preview.scope))
      ) {
        summary.failed += 1;
        summary.errors.push(`${id.slice(-8)}：存在引用记录，禁止删除`);
        continue;
      }

      await adminRequest(
        `/api/admin/data/${encodeURIComponent(resource)}/${encodeURIComponent(id)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "EXECUTE_DELETE",
            previewId: preview.previewId,
            expectedRevision: detail.state.revision,
            reason: trimmed,
            idempotencyKey: crypto.randomUUID(),
          }),
        },
      );
      summary.ok += 1;
    } catch (reason2) {
      summary.failed += 1;
      summary.errors.push(`${id.slice(-8)}：${errorText(reason2, "删除失败")}`);
    }
  }

  return summary;
}

type ReviewChecklist = {
  profile: boolean;
  location: boolean;
  pricing: boolean;
  health: boolean;
  experience: boolean;
  history: boolean;
};

const emptyChecklist: ReviewChecklist = {
  profile: false,
  location: false,
  pricing: false,
  health: false,
  experience: false,
  history: false,
};

/** Sequential REJECT via /api/admin/reviews/:id/decision. */
export async function batchRejectReviews(
  items: Array<{ id: string; version: number; status: string }>,
  reason: string,
): Promise<BatchResultSummary> {
  const trimmed = reason.trim();
  const summary: BatchResultSummary = { ok: 0, failed: 0, errors: [] };

  for (const item of items) {
    if (item.status !== "PENDING" && item.status !== "NEEDS_MORE_INFO") {
      summary.failed += 1;
      summary.errors.push(`${item.id.slice(-8)}：状态不可驳回（${item.status}）`);
      continue;
    }
    try {
      const payload = {
        action: "REJECT" as const,
        version: item.version,
        checklist: emptyChecklist,
        reason: trimmed,
      };
      await adminRequest(`/api/admin/reviews/${encodeURIComponent(item.id)}/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify(payload),
      });
      summary.ok += 1;
    } catch (reason2) {
      summary.failed += 1;
      summary.errors.push(`${item.id.slice(-8)}：${errorText(reason2, "驳回失败")}`);
    }
  }

  return summary;
}

/** Sequential accept via /api/admin/complaints/:id/accept (SUBMITTED only). */
export async function batchAcceptComplaints(ids: string[]): Promise<BatchResultSummary> {
  const summary: BatchResultSummary = { ok: 0, failed: 0, errors: [] };

  for (const id of ids) {
    try {
      await adminRequest(`/api/admin/complaints/${encodeURIComponent(id)}/accept`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      summary.ok += 1;
    } catch (reason2) {
      summary.failed += 1;
      summary.errors.push(`${id.slice(-8)}：${errorText(reason2, "受理失败")}`);
    }
  }

  return summary;
}
