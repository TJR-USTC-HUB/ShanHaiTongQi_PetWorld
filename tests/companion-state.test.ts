import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const companion = require("../public/pet-world-companion-state.js") as {
  derive(input: { order?: unknown; page?: string; loading?: boolean; error?: string }): { state: string; text: string };
  records(order: unknown): { id: string; title: string; createdAt: string }[];
};
const orderWithTask = (task: object, extra = {}) => ({ status: "IN_PROGRESS", visitsV13: [{ tasks: [task] }], ...extra });

describe("伙伴只表达服务端已有事实", () => {
  it("打开报告页不会虚构报告或完成结论", () => {
    const view = companion.derive({ page: "report", order: { status: "IN_PROGRESS" } });
    expect(view.state).toBe("idle");
    expect(view.text).not.toMatch(/都做到了|报告.*好了|完成/);
  });
  it("没有订单时首页安静陪伴，对话页递纸条", () => {
    expect(companion.derive({ page: "home" }).state).toBe("idle");
    expect(companion.derive({ page: "publish" }).state).toBe("note");
  });
  it("双方确认前只提示草案，等待接单不表示已经匹配成功", () => {
    expect(companion.derive({ order: { status: "PLAN_REVIEW", contractReview: { current: {}, ownerConfirmed: false } } }).state).toBe("flag");
    expect(companion.derive({ order: { status: "PROVIDER_PENDING" } }).state).toBe("waiting");
  });
  it.each(["LOCATION_UNVERIFIED", "LOCATION_FLAGGED"])("签到位置 %s 不声称在约定区域", (state) => {
    const view = companion.derive({ order: { visitsV13: [{ checkinAt: "2026-11-16T01:00:00Z", checkinState: state }] } });
    expect(view.state).toBe("issue"); expect(view.text).not.toContain("附近");
  });
  it("只有已签到且位置核验合理才显示区域附近", () => {
    expect(companion.derive({ order: { visitsV13: [{ checkinAt: "2026-11-16T01:00:00Z", checkinState: "LOCATION_PLAUSIBLE" }] } }).text).toContain("约定区域附近");
  });
  it("照片保存不等于通过核验", () => {
    const view = companion.derive({ order: orderWithTask({ evidences: [{ evidenceRole: "BEFORE" }] }) });
    expect(view.state).toBe("uploaded"); expect(view.text).toContain("请看核验记录");
  });
  it("待补工单优先于照片和报告，并准确显示缺少后图", () => {
    const view = companion.derive({ order: orderWithTask({ fulfillmentState: "INSUFFICIENT", issues: [{ status: "OPEN" }], requiredEvidence: ["BEFORE", "AFTER"], evidences: [{ evidenceRole: "BEFORE" }] }, { reportsV13: [{ id: "report" }] }) });
    expect(view.state).toBe("issue"); expect(view.text).toBe("还需补充：操作后照片");
  });
  it("补证成功且工单已处理后恢复报告状态", () => {
    expect(companion.derive({ order: orderWithTask({ fulfillmentState: "EVIDENCE_SUPPORTED", issues: [{ status: "RESOLVED" }] }, { reportsV13: [{ id: "report" }] }) }).state).toBe("report");
  });
  it("取消或读取失败不展示成功姿态", () => {
    expect(companion.derive({ order: { status: "CANCELLED", reportsV13: [{}] } }).state).toBe("idle");
    expect(companion.derive({ error: "network", order: { reportsV13: [{}] } }).text).toContain("请重试");
  });
  it("记录只摘取标题与时间，不显示 payload、原始模型输入或地址", () => {
    const output = companion.records({ eventsV13: [{ id: "event", eventType: "AGENT_ISSUE_OPENED", createdAt: "2026-11-16", payload: { address: "PRIVATE_ADDRESS", prompt: "PRIVATE_PROMPT" } }] });
    expect(output[0].title).toBe("照护助手创建工单");
    expect(JSON.stringify(output)).not.toMatch(/PRIVATE_|payload|prompt|address/);
  });
});
