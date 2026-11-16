import { applyOwnerDelegation, verifyTask } from "@/server/orders/fulfillment";
import { createProductLlmAdapter } from "@/server/ai/usage-store";
import { scheduleVerificationStage } from "./workflow-runner";

/**
 * 宠托师提交照片/任务后的核验调度（真实模型时）：
 *  1. 照片先存下来、主人马上能看到（提交接口立即返回，不等核验）；
 *  2. 后台再做规则核验 + 图片内容检查（大模型），结果出来后宠托师和主人都能看到 AI 建议；
 *  3. 主人如果选了“AI 自行判定”，核验一完成就按 AI 的结论处理；
 *  4. 最后让核验阶段的模型复核（同一订单合并成一轮）。
 * 同一任务正在核验时只补排一轮，不叠加。没有真实模型（fake）时调用方走原来的同步路径。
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
        try { await verifyTask(input.taskId, state.actorId); } catch { /* 核验失败不影响已保存的照片；下一次提交会再核验 */ }
        try { await applyOwnerDelegation(input.taskId); } catch { /* 主人的选择稍后还会再处理 */ }
      } while (state.rerun);
    } finally { queue.delete(input.taskId); }
    void scheduleVerificationStage({ orderId: input.orderId, trigger: state.trigger, actorId: state.actorId });
  })();
  return { scheduled: true };
}
