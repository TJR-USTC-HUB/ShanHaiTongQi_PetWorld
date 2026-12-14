"use client";

import Link from "next/link";

/**
 * Read-only bridge from the generic managed-record console to the real domain
 * admin workflows. It never writes the generic record; it only resolves a safe
 * domain route from read-only values that the caller already renders. When a
 * required business identifier (e.g. orderId) is missing it reports that miss
 * explicitly instead of guessing a target.
 */
export function ManagedDomainEntry({
  resource,
  recordId,
  values,
}: {
  resource: string;
  recordId: string;
  values: Record<string, unknown>;
}) {
  const safeId = stringValue(recordId);

  const link = (href: string, label: string, caution?: string) => (
    <section className="admin-section">
      <p className="admin-muted">
        该记录的写入由业务领域流程负责，此处不回写通用状态字段。
      </p>
      <div className="admin-actions">
        <Link className="admin-button" href={href}>
          {label}
        </Link>
      </div>
      {caution ? <p className="admin-muted">{caution}</p> : null}
    </section>
  );

  const missing = (detail: string) => (
    <section className="admin-section">
      <p className="admin-alert">缺少可用的业务关联编号：{detail}。为避免误跳转，此处不生成入口，请回到对应业务列表核对。</p>
    </section>
  );

  const orderEntry = (label: string) => {
    const orderId = stringValue(values.orderId);
    if (!orderId) {
      return missing("orderId 未在记录字段中提供，无法定位真实订单");
    }
    return link(
      `/admin/orders/${encodeURIComponent(orderId)}`,
      label,
      "订单进度、双方确认、联系方式与取消均由订单领域流程维护；此处跳转的订单详情为只读查看与领域内操作入口。",
    );
  };

  switch (resource) {
    case "orders": {
      if (!safeId) return missing("订单号 (id) 为空");
      return link(
        `/admin/orders/${encodeURIComponent(safeId)}`,
        "打开订单工作台（进度 / 联系 / 取消）",
        "订单真实状态、双方确认与支付字段由订单领域维护；新建订单固定为 DRAFT。",
      );
    }
    case "tasks":
    case "visits":
    case "contracts":
    case "evidences":
    case "verifications":
    case "reports":
    case "billing":
    case "wallet-entries":
    case "payment-orders":
      return orderEntry("打开关联订单详情");
    case "complaints": {
      if (!safeId) return missing("投诉编号 (id) 为空");
      return link(
        `/admin/complaints/${encodeURIComponent(safeId)}`,
        "打开投诉详情（受理 / 沟通 / 退款处理）",
        "投诉处理与模拟退款均属客服领域动作；退款不涉及真实资金，账务结果不可回退。",
      );
    }
    case "provider-applications": {
      if (safeId) {
        return link(
          `/admin/reviews/${encodeURIComponent(safeId)}`,
          "打开宠托师审核详情（通过 / 退回 / 不通过）",
          "审核详情页以申请单 id 定位；审核结论须逐项核对后由人工决定，将写入领域审核日志。若该编号并非审核用的申请单 id，请回到申请队列按申请人筛选后打开。",
        );
      }
      return missing("申请单编号 (id) 为空，无法打开宠托师审核详情");
    }
    case "providers": {
      return link(
        "/admin/reviews",
        "前往宠托师审核队列",
        "服务者资质审核须在审核队列中按申请人筛选后处理；此处不提供直接改写上架/状态。",
      );
    }
    case "users": {
      return link("/admin/users", "前往用户管理", "用户角色的领域改动请在用户管理内按受控操作进行。");
    }
    case "pets": {
      return link("/admin/pets", "前往宠物与口袋管理", "宠物档案与口袋内容在宠物管理中维护，此处不回写。");
    }
    case "knowledge-cards": {
      return link(
        "/admin/knowledge",
        "前往知识卡片审核",
        "知识卡片只能经兽医审核流程改写或下线；原始卡片版本不可就地覆盖，改走审核动作生成新版本。",
      );
    }
    case "provider-documents": {
      const applicationId = stringValue(values.applicationId);
      if (!applicationId) {
        return missing("applicationId 未在记录字段中提供，无法定位宠托师审核详情");
      }
      return link(
        `/admin/reviews/${encodeURIComponent(applicationId)}`,
        "打开宠托师审核详情（维护资格材料）",
        "资格材料的状态、有效期与补充上传均在宠托师审核领域内操作并记录审计，此处不直接覆盖字段。",
      );
    }
    case "media":
      return null;
    default:
      return null;
  }
}

function stringValue(raw: unknown): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed;
  }
  return "";
}
