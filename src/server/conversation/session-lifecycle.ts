/**
 * 会话归档协议（纯函数，规则写死、可测试；说明见 docs/会话归档协议.md）。
 *
 * 目的：已完成、已取消、失败或被遗弃的会话自动进入“历史会话”，不再作为“当前会话”，
 * 这样下一个需求总是从干净的新会话开始，不会被旧会话里的半成品宠物草稿、需求草稿牵连。
 */
export const SESSION_RULES = {
  /** 空会话（没有消息、没有草稿、没有订单）超过这个时间：一次对话没有成功发出/保存就离开了，判定为失败会话 */
  emptyAbandonedMs: 30 * 60_000,
  /** 没有订单的会话超过这个时间没有任何更新：被遗弃 */
  staleNoOrderMs: 6 * 3_600_000,
  /** 订单还停在“草稿/待补充”的会话超过这个时间没有更新：被遗弃（订单本身保留，可从订单列表进入） */
  staleOrderDraftMs: 24 * 3_600_000,
} as const;

export type SessionArchiveReason =
  | "ORDER_COMPLETED"   // 订单已验收完成/已归档
  | "ORDER_CANCELLED"   // 订单已取消
  | "ORDER_ABANDONED"   // 订单停在草稿/待补充且长时间没动
  | "EMPTY_ABANDONED"   // 空会话：失败或没有开始
  | "STALE_NO_ORDER";   // 没有订单且长时间没动（含半成品草稿）

export type SessionFacts = {
  now: Date;
  phase: string;
  createdAt: Date;
  updatedAt: Date;
  /** 绑定的订单状态；没有订单为 null */
  orderStatus: string | null;
  messageCount: number;
  /** 是否有宠物草稿或需求草稿 */
  hasDrafts: boolean;
};

export type SessionVerdict = { archive: false } | { archive: true; reason: SessionArchiveReason };

export function classifySession(facts: SessionFacts): SessionVerdict {
  if (facts.phase === "ARCHIVED") return { archive: false };
  const idle = facts.now.getTime() - facts.updatedAt.getTime();
  const age = facts.now.getTime() - facts.createdAt.getTime();
  if (facts.orderStatus) {
    if (facts.orderStatus === "COMPLETED" || facts.orderStatus === "ARCHIVED") return { archive: true, reason: "ORDER_COMPLETED" };
    if (facts.orderStatus === "CANCELLED") return { archive: true, reason: "ORDER_CANCELLED" };
    if ((facts.orderStatus === "DRAFT" || facts.orderStatus === "NEEDS_INFO") && idle > SESSION_RULES.staleOrderDraftMs) return { archive: true, reason: "ORDER_ABANDONED" };
    return { archive: false };
  }
  if (facts.messageCount === 0 && !facts.hasDrafts && age > SESSION_RULES.emptyAbandonedMs) return { archive: true, reason: "EMPTY_ABANDONED" };
  if (idle > SESSION_RULES.staleNoOrderMs) return { archive: true, reason: "STALE_NO_ORDER" };
  return { archive: false };
}
