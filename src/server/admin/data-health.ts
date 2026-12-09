import { prisma } from "@/server/db";
import { V5ApiError } from "@/lib/auth/guard";
import { AdminRole, OrderStatusV13, ReportStatusV13 } from "@prisma/client";

/**
 * Read-only data pollution inspector for SUPER admins.
 *
 * Surfaces human-reviewable findings about suspected duplicate records, stale
 * agent sessions, dangling avatar references and completed/archived orders
 * missing an accepted report. It never mutates data, never returns raw chat or
 * address detail, and never treats a normal pending order, unpaid completed
 * order or an open complaint as pollution on its own.
 */

export interface DataHealthActor {
  id: string;
  role: string;
}

export interface DataHealthQuery {
  ownerId?: string;
  limit?: number;
}

export type DataHealthSeverity = "review" | "error";

export interface DataHealthFinding {
  code: string;
  severity: DataHealthSeverity;
  title: string;
  description: string;
  resource: string;
  recordIds: string[];
  ownerId?: string;
  count: number;
}

export interface DataHealthScope {
  ownerId?: string;
  limit: number;
  complete: boolean;
}

export interface DataHealthCounts {
  /** Number of findings per code. */
  byCode: Record<string, number>;
  /** Number of distinct records referenced by any finding. */
  affectedRecords: number;
  /** Total findings (one per group). */
  findings: number;
}

export interface DataHealthReport {
  checkedAt: string;
  scope: DataHealthScope;
  findings: DataHealthFinding[];
  counts: DataHealthCounts;
}

const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const STALE_SESSION_DAYS = 30;

function clampLimit(input: number | undefined): number {
  if (typeof input !== "number" || !Number.isFinite(input)) return DEFAULT_LIMIT;
  const rounded = Math.floor(input);
  if (rounded < MIN_LIMIT) return MIN_LIMIT;
  if (rounded > MAX_LIMIT) return MAX_LIMIT;
  return rounded;
}

async function requireSuperFromDb(actor: DataHealthActor): Promise<string> {
  if (!actor || typeof actor.id !== "string" || actor.id.length === 0) {
    throw new V5ApiError("UNAUTHORIZED", "未登录管理员", 401);
  }
  const admin = await prisma.adminAccount.findUnique({
    where: { id: actor.id },
    select: { role: true, status: true },
  });
  if (!admin || admin.role !== AdminRole.SUPER || admin.status !== "ACTIVE") {
    throw new V5ApiError("FORBIDDEN", "需要超级管理员权限", 403);
  }
  return actor.id;
}

/** Compute duplicate groups over a bounded page. Returns groups whose count > 1. */
function groupDuplicates<T extends { key: string; rowId: string; ownerId: string }>(rows: T[]): Array<{
  key: string;
  ownerId: string;
  recordIds: string[];
}> {
  const map = new Map<string, { ownerId: string; ids: string[] }>();
  for (const row of rows) {
    const existing = map.get(row.key);
    if (existing) existing.ids.push(row.rowId);
    else map.set(row.key, { ownerId: row.ownerId, ids: [row.rowId] });
  }
  const out: Array<{ key: string; ownerId: string; recordIds: string[] }> = [];
  for (const [key, value] of map) {
    if (value.ids.length > 1) out.push({ key, ownerId: value.ownerId, recordIds: value.ids });
  }
  return out;
}

interface Capped<T> {
  rows: T[];
  complete: boolean;
}

/**
 * Inspect data health for the calling SUPER admin. This is a pure read: it
 * performs no writes and returns no chat text, door numbers or address detail.
 */
export async function inspectDataHealth(
  actor: DataHealthActor,
  query: DataHealthQuery,
): Promise<DataHealthReport> {
  await requireSuperFromDb(actor);
  const limit = clampLimit(query.limit);
  const ownerFilter = query.ownerId && query.ownerId.trim().length > 0 ? query.ownerId.trim() : undefined;
  const fetchedAt = new Date();
  const staleThreshold = new Date(fetchedAt.getTime() - STALE_SESSION_DAYS * 24 * 60 * 60 * 1000);

  const findings: DataHealthFinding[] = [];
  let complete = true;

  const ownerOr = ownerFilter ? { ownerId: ownerFilter } : {};

  // 1. Duplicate pets: same owner + name + species. Only treated as a hint.
  {
    const rows: Capped<{ id: string; ownerId: string; name: string; species: string }> = await prisma.pet
      .findMany({
        where: ownerFilter ? { ownerId: ownerFilter } : {},
        select: { id: true, ownerId: true, name: true, species: true },
        orderBy: { createdAt: "desc" },
        take: limit * 4 + 1,
      })
      .then((list) => {
        if (list.length > limit * 4) {
          return { rows: list.slice(0, limit * 4), complete: false };
        }
        return { rows: list, complete: true };
      });
    if (!rows.complete) complete = false;
    const grouped = groupDuplicates(
      rows.rows.map((r) => ({
        key: `${r.ownerId}::${r.name.trim().toLowerCase()}::${r.species.trim().toLowerCase()}`,
        rowId: r.id,
        ownerId: r.ownerId,
      })),
    );
    for (const group of grouped) {
      findings.push({
        code: "DUPLICATE_PET",
        severity: "review",
        title: "疑似重复宠物档案",
        description:
          "同一主人下存在名称与物种相同的宠物档案，可能为重复录入。请人工核对，不自动合并或删除。",
        resource: "pets",
        recordIds: group.recordIds,
        ownerId: group.ownerId,
        count: group.recordIds.length,
      });
    }
  }

  // 2. Duplicate service addresses: owner + city + district + detail. Detail is
  // used only in a server-side grouping key; only ids and a human reason are returned.
  {
    const rows = await prisma.serviceAddress.findMany({
      where: ownerFilter ? { ownerId: ownerFilter } : {},
      select: { id: true, ownerId: true, city: true, district: true, detail: true },
      orderBy: { createdAt: "desc" },
      take: limit * 4 + 1,
    });
    let boundedRows = rows;
    if (rows.length > limit * 4) {
      boundedRows = rows.slice(0, limit * 4);
      complete = false;
    }
    const grouped = groupDuplicates(
      boundedRows.map((r) => ({
        // detail is folded into a per-call opaque key so we never emit it back.
        key: JSON.stringify([r.ownerId, r.city.trim().toLowerCase(), r.district.trim().toLowerCase(), r.detail.trim()]),
        rowId: r.id,
        ownerId: r.ownerId,
      })),
    );
    for (const group of grouped) {
      findings.push({
        code: "DUPLICATE_ADDRESS",
        severity: "review",
        title: "疑似重复服务地址",
        description:
          "同一主人下存在城市、区县、详细地址相同的服务地址，可能为重复录入。请人工核对，不自动删除。",
        resource: "addresses",
        recordIds: group.recordIds,
        ownerId: group.ownerId,
        count: group.recordIds.length,
      });
    }
  }

  // 3. Stale unlinked agent sessions: orderId null and not updated for 30+ days.
  {
    const rows = await prisma.agentSession.findMany({
      where: { orderId: null, updatedAt: { lt: staleThreshold }, ...ownerOr },
      select: { id: true, ownerId: true, updatedAt: true },
      orderBy: { updatedAt: "asc" },
      take: limit + 1,
    });
    let staleRows = rows;
    if (rows.length > limit) {
      staleRows = rows.slice(0, limit);
      complete = false;
    }
    // Group per owner so the finding stays readable; ids only.
    const perOwner = new Map<string, string[]>();
    for (const row of staleRows) {
      const bucket = perOwner.get(row.ownerId);
      if (bucket) bucket.push(row.id);
      else perOwner.set(row.ownerId, [row.id]);
    }
    for (const [ownerId, ids] of perOwner) {
      findings.push({
        code: "STALE_UNLINKED_SESSION",
        severity: "review",
        title: "长期未关联订单的对话会话",
        description: `超过 ${STALE_SESSION_DAYS} 天未关联订单且未更新的对话会话，建议人工确认是否仍需要保留。`,
        resource: "conversations",
        recordIds: ids,
        ownerId,
        count: ids.length,
      });
    }
  }

  // 4. Dangling Pet.avatarMediaId pointing at a Media record that does not exist.
  {
    const rows = await prisma.pet.findMany({
      where: { avatarMediaId: { not: null }, ...(ownerFilter ? { ownerId: ownerFilter } : {}) },
      select: { id: true, ownerId: true, avatarMediaId: true },
      orderBy: { createdAt: "desc" },
      take: limit * 4 + 1,
    });
    let bounded = rows;
    if (rows.length > limit * 4) {
      bounded = rows.slice(0, limit * 4);
      complete = false;
    }
    const mediaIds = Array.from(
      new Set(bounded.map((r) => r.avatarMediaId).filter((v): v is string => typeof v === "string")),
    );
    if (mediaIds.length > 0) {
      const existing = await prisma.media.findMany({
        where: { id: { in: mediaIds } },
        select: { id: true },
      });
      const existingSet = new Set(existing.map((m) => m.id));
      const dangling = bounded.filter((r) => typeof r.avatarMediaId === "string" && !existingSet.has(r.avatarMediaId));
      const perOwner = new Map<string, string[]>();
      for (const row of dangling) {
        const bucket = perOwner.get(row.ownerId);
        if (bucket) bucket.push(row.id);
        else perOwner.set(row.ownerId, [row.id]);
      }
      for (const [ownerId, ids] of perOwner) {
        findings.push({
          code: "DANGLING_AVATAR",
          severity: "error",
          title: "头像媒体引用无效",
          description: "宠物的头像媒体 id 指向不存在的 Media 记录，请人工确认后重新设置头像。",
          resource: "pets",
          recordIds: ids,
          ownerId,
          count: ids.length,
        });
      }
    }
  }

  // 5. COMPLETED / ARCHIVED orders missing an ACCEPTED report with acceptedAt.
  {
    const rows = await prisma.order.findMany({
      where: {
        status: { in: [OrderStatusV13.COMPLETED, OrderStatusV13.ARCHIVED] },
        ...(ownerFilter ? { ownerId: ownerFilter } : {}),
      },
      select: {
        id: true,
        ownerId: true,
        reportsV13: {
          where: { status: ReportStatusV13.ACCEPTED },
          select: { id: true, acceptedAt: true },
        },
      },
      orderBy: { updatedAt: "desc" },
      take: limit + 1,
    });
    let bounded = rows;
    if (rows.length > limit) {
      bounded = rows.slice(0, limit);
      complete = false;
    }
    const perOwner = new Map<string, string[]>();
    for (const row of bounded) {
      const hasAccepted = row.reportsV13.some(
        (report) => report.acceptedAt !== null && report.acceptedAt !== undefined,
      );
      if (hasAccepted) continue;
      const bucket = perOwner.get(row.ownerId);
      if (bucket) bucket.push(row.id);
      else perOwner.set(row.ownerId, [row.id]);
    }
    for (const [ownerId, ids] of perOwner) {
      findings.push({
        code: "MISSING_ACCEPTED_REPORT",
        severity: "review",
        title: "已完成订单缺少已验收报告",
        description:
          "订单已被标记为 COMPLETED 或 ARCHIVED，但没有 ACCEPTED 状态的履约报告或缺少验收时间。请人工核对，不自动回写状态。",
        resource: "orders",
        recordIds: ids,
        ownerId,
        count: ids.length,
      });
    }
  }

  const byCode: Record<string, number> = {};
  const affected = new Set<string>();
  for (const finding of findings) {
    byCode[finding.code] = (byCode[finding.code] ?? 0) + 1;
    for (const id of finding.recordIds) affected.add(id);
  }

  const scope: DataHealthScope = {
    ...(ownerFilter ? { ownerId: ownerFilter } : {}),
    limit,
    complete,
  };

  return {
    checkedAt: fetchedAt.toISOString(),
    scope,
    findings,
    counts: {
      byCode,
      affectedRecords: affected.size,
      findings: findings.length,
    },
  };
}
