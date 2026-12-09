import { applyOwnerDelegation, verifyTask } from "@/server/orders/fulfillment";
import { createProductLlmAdapter } from "@/server/ai/usage-store";

/**
 * 宠托师提交照片/任务后的核验调度（真实模型时）：
 *  1. 照片先存下来、主人马上能看到（提交接口立即返回，不等核验）；
 *  2. 后台做规则核验 + 图片内容检查（真实大模型），结果出来后宠托师和主人都能看到 AI 建议；
 *  3. 主人如果选了“AI 自行判定”，核验一完成就按 AI 的结论处理。
 *
 * 设计要点（本文件负责真实模型提交后的核验调度）：
 *  - verifyTask（领域核验）是核验结论的唯一权威：它同时写出 verification 记录、
 *    task.fulfillmentState、issue/notification，并把真实模型模式如实记入 ruleFindings。
 *    这里绝不能再调用一次通用的核验阶段 agent（scheduleVerificationStage）：那会重新记录一遍
 *    check 证据（会写成“图片内容未经模型判断”/SELF_REPORTED），为同一批事实再开
 *    HUMAN_REVIEW / SELF_REPORTED 版本和工单，覆盖掉刚才权威的结论并额外消耗模型配额。
 *  - 没有真实模型（fake）时，调用方走原有的同步/手动路径，本函数不参与。
 *  - 同一任务正在核验时只记“补排一轮”，不叠加并发（coalescing）；不同任务互不阻塞。
 *
 * 注意：这里删掉的是“重复的通用核验阶段”，而不是真实 VLM —— 真正的图片内容检查仍由
 * verifyTask 内部调用（inspectTaskPhotos / compareTaskPhotos），真实模型照常被调用。
 */
export function realModelActive(): boolean {
  try { return createProductLlmAdapter().mode === "real"; } catch { return false; }
}

const queue = new Map<string, { rerun: boolean; actorId: string; trigger: string; orderId: string }>();

export function scheduleTaskVerification(input: { taskId: string; orderId: string; actorId: string; trigger: string }): { scheduled: true } {
  const running = queue.get(input.taskId);
  if (running) { running.rerun = true; running.trigger = input.trigger; return { scheduled: true }; }
  const state = { rerun: false, actorId: input.actorId, trigger: input.trigger, orderId: input.orderId };
  queue.set(input.taskId, state);
  void (async () => {
    try {
      do {
        state.rerun = false;
        // 领域核验是唯一权威：规则 +（真实）视觉模型，并写入核验记录/任务状态/工单/通知。
        // 失败不吞掉后续目的：照片已经保存，下一次提交或补证会再核验。
        try { await verifyTask(input.taskId, state.actorId); } catch { /* verification failure keeps saved evidence; retried on next submit/recheck */ }
        // 主人若选了“AI 自行判定”，核验一完成就按权威结论处理。
        try { await applyOwnerDelegation(input.taskId); } catch { /* owner delegation is retried on later reads */ }
      } while (state.rerun);
    } finally { queue.delete(input.taskId); }
    // 不再启动重复的通用核验阶段（scheduleVerificationStage）：verifyTask 已经把事实写全。
    // 直接调 scheduleVerificationStage 的 fake/人工工作流由其它调用方保留，不受影响。
  })();
  return { scheduled: true };
}
