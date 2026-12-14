import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { prisma } from "@/server/db";

export type AdminNotificationItem = {
  id: string;
  title: string;
  hint: string;
  count: number;
  href: string;
  urgency: "high" | "normal";
};

export async function GET() {
  try {
    const admin = await requireAdmin();
    const canReview = admin.role === "REVIEWER" || admin.role === "SUPER";
    const canSupport = admin.role === "SUPPORT" || admin.role === "SUPER";

    const [
      pendingApplications,
      needsMoreInfoApplications,
      submittedComplaints,
      openComplaints,
      humanIssues,
      openIssues,
      draftCards,
      newSignals,
      pendingAnswers,
    ] = await Promise.all([
      canReview ? prisma.providerApplication.count({ where: { status: "pending" } }) : 0,
      canReview ? prisma.providerApplication.count({ where: { status: "needs_more_info" } }) : 0,
      canSupport ? prisma.complaint.count({ where: { status: "SUBMITTED" } }) : 0,
      canSupport
        ? prisma.complaint.count({
            where: { status: { in: ["IN_PROGRESS", "WAITING_RESPONDENT", "WAITING_COMPLAINANT", "ANSWERED"] } },
          })
        : 0,
      canSupport ? prisma.issueV13.count({ where: { status: "HUMAN_REVIEW" } }) : 0,
      canSupport
        ? prisma.issueV13.count({ where: { status: { in: ["OPEN", "RECHECKING", "UNRESOLVED"] } } })
        : 0,
      canReview ? prisma.knowledgeCard.count({ where: { status: "DRAFT" } }) : 0,
      canReview ? prisma.knowledgeSignal.count({ where: { status: "NEW" } }) : 0,
      canReview ? prisma.answerReview.count({ where: { status: "PENDING" } }) : 0,
    ]);

    const catalog: AdminNotificationItem[] = [
      {
        id: "reviews-pending",
        title: "待审核宠托师申请",
        hint: "新人入驻，需人工核对资料后决定",
        count: pendingApplications,
        href: "/admin/reviews?status=PENDING",
        urgency: "high",
      },
      {
        id: "reviews-more-info",
        title: "待补充宠托师申请",
        hint: "已退回，申请人补齐后需再审",
        count: needsMoreInfoApplications,
        href: "/admin/reviews?status=NEEDS_MORE_INFO",
        urgency: "normal",
      },
      {
        id: "complaints-submitted",
        title: "待受理投诉",
        hint: "新投诉尚未接手",
        count: submittedComplaints,
        href: "/admin/complaints?status=SUBMITTED",
        urgency: "high",
      },
      {
        id: "complaints-open",
        title: "处理中投诉",
        hint: "沟通、补证或待结案",
        count: openComplaints,
        href: "/admin/complaints",
        urgency: "normal",
      },
      {
        id: "issues-human",
        title: "待人工复核工单",
        hint: "规则无法自动闭环，需客服判定",
        count: humanIssues,
        href: "/admin/complaints?tab=issues",
        urgency: "high",
      },
      {
        id: "issues-open",
        title: "未关闭履约工单",
        hint: "进行中、复核中或未解决",
        count: openIssues,
        href: "/admin/complaints?tab=issues",
        urgency: "normal",
      },
      {
        id: "knowledge-draft",
        title: "待审核知识卡片",
        hint: "草稿须兽医/审核员过目后才可作为依据",
        count: draftCards,
        href: "/admin/knowledge",
        urgency: "normal",
      },
      {
        id: "knowledge-signals",
        title: "待处理知识信号",
        hint: "缺口、漏报或评测失败待起草/忽略",
        count: newSignals,
        href: "/admin/knowledge",
        urgency: "normal",
      },
      {
        id: "knowledge-answers",
        title: "待审核模型回答",
        hint: "安全提醒/观察规划须人工通过或改写",
        count: pendingAnswers,
        href: "/admin/knowledge",
        urgency: "high",
      },
    ];

    const items = catalog.filter((item) => item.count > 0);
    const total = items.reduce((sum, item) => sum + item.count, 0);
    return jsonOk({ total, items }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}
