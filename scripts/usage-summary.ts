import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getAiUsageReport } from "../src/server/admin/usage";

/**
 * 从数据库生成《AI 用量与投入产出总结》markdown：  pnpm exec tsx scripts/usage-summary.ts [--out=docs/AI用量与投入产出总结.md]
 * 口径：只算模型 token 的估算成本（单价见 config/llm-pricing.json，是估算值），服务器和人工审核忽略不计；每单收入按假设值。
 */
const out = path.resolve(process.argv.find((item) => item.startsWith("--out="))?.slice(6) ?? "docs/AI用量与投入产出总结.md");
const tok = (value: number) => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(2)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(Math.round(value)));
const yuan = (value: number, digits = 3) => `¥${value.toFixed(digits)}`;
const n = (value: number) => Math.round(value).toLocaleString("zh-CN");
const FEATURES: Record<string, string> = {
  conversation_extraction: "对话理解（提取需求）", conversation_reply: "对话回复", care_contract: "生成照护协议", "agent_stage_intake-planning": "建单规划（Agent）",
  agent_stage_verification: "履约核验（Agent）", agent_stage_summary: "报告摘要（Agent）", evidence_vision: "照片识别", fulfillment_report_summary: "服务报告摘要",
  fulfillment_observation: "观察文字理解", fulfillment_exception: "异常处理建议", care_plan: "规划",
};

async function main() {
  const r = await getAiUsageReport();
  const a = r.assumed.allOrders;
  const date = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
  const lines: string[] = [];
  lines.push("# 山海同栖 · AI 用量与投入产出总结", "");
  lines.push(`生成时间：${date}（北京时间）。数据来自当前数据库，**含大量测试和演示订单**，只用于量级参考。`, "");
  lines.push("## 一、口径", "",
    "- **投入**：只算模型 token 的**估算成本**（单价是估算值，不是账单，见 `config/llm-pricing.json`）。**服务器和人工审核成本忽略不计。**",
    `- **产出**：假设**每单收入 ${yuan(r.assumed.revenuePerOrderCny, 2)}**（用户给定的假设）。`,
    "- 只统计成功的真实模型调用；规则回退（没有调用模型）不计 token。", "",
    "估算单价（元 / 百万 tokens）：", "", "| 模型 | 输入 | 输出 |", "|---|---|---|",
    ...Object.entries(r.pricing.models).map(([name, price]) => `| ${name} | ${price.input} | ${price.output} |`),
    `| 其他模型（默认） | ${r.pricing.default.input} | ${r.pricing.default.output} |`, "");
  lines.push("## 二、Token 统计", "", "| 范围 | 成功调用 | 输入 tokens | 输出 tokens | 合计 | 估算成本 |", "|---|---|---|---|---|---|",
    `| 今日 | ${n(r.today.calls)} | ${tok(r.today.inputTokens)} | ${tok(r.today.outputTokens)} | ${tok(r.today.tokens)} | ${yuan(r.today.costCny)} |`,
    `| 累计 | ${n(r.totals.calls)} | ${tok(r.totals.inputTokens)} | ${tok(r.totals.outputTokens)} | ${tok(r.totals.tokens)} | ${yuan(r.totals.costCny)} |`, "",
    `今日额度：${n(r.today.calls)} / ${n(r.today.dailyLimit)} 次（${Math.round((r.today.calls / Math.max(1, r.today.dailyLimit)) * 100)}%）；今日规则回退 ${n(r.today.fallbacks)} 次，累计回退 ${n(r.totals.fallbacks)} 次。`, "");
  lines.push("**近 7 日**", "", "| 日期 | 成功调用 | 合计 tokens | 估算成本 |", "|---|---|---|---|", ...r.last7Days.map((day) => `| ${day.day} | ${n(day.calls)} | ${tok(day.tokens)} | ${yuan(day.costCny)} |`), "");
  lines.push("**按模型**", "", "| 模型 | 成功调用 | 输入 | 输出 | 估算成本 |", "|---|---|---|---|---|", ...r.byModel.map((row) => `| ${row.name} | ${n(row.calls)} | ${tok(row.inputTokens)} | ${tok(row.outputTokens)} | ${yuan(row.costCny)} |`), "");
  lines.push("**按功能（最费 token 的前 12 项）**", "", "| 功能 | 成功调用 | 回退 | 输入 | 输出 | 估算成本 |", "|---|---|---|---|---|---|", ...r.byFeature.map((row) => `| ${FEATURES[row.name] ?? row.name} | ${n(row.calls)} | ${n(row.fallbacks)} | ${tok(row.inputTokens)} | ${tok(row.outputTokens)} | ${yuan(row.costCny)} |`), "");
  lines.push("## 三、成本统计（按订单）", "",
    `- 有 AI 调用的订单：**${a.orders} 个**；这些订单的 AI 估算成本合计 **${yuan(a.costCny)}**。`,
    `- **平均每单 AI 成本：${yuan(a.avgCostCny)}**（约 ${n(r.perOrder.avgTokens)} tokens / 单）。`, "");
  lines.push("## 四、投入产出比（假设每单收入 " + yuan(r.assumed.revenuePerOrderCny, 2) + "）", "",
    "| 口径 | 订单数 | 产出（假设） | 投入（AI 估算成本） | 平均每单成本 | 每单净收益 | 投入产出比 |", "|---|---|---|---|---|---|---|",
    `| 全部有 AI 调用的订单 | ${a.orders} | ${yuan(a.revenueCny, 2)} | ${yuan(a.costCny)} | ${yuan(a.avgCostCny)} | ${yuan(a.netPerOrderCny)} | **${a.ratio === null ? "—" : `${a.ratio.toFixed(1)} 倍`}** |`, "",
    `**投入产出比 = 每单假设收入 ÷ 平均每单 AI 成本 = ${yuan(r.assumed.revenuePerOrderCny, 2)} ÷ ${yuan(a.avgCostCny)} ≈ ${a.ratio === null ? "—" : `${a.ratio.toFixed(1)} 倍`}。**`, "",
    `- 每单收入 ${yuan(r.assumed.revenuePerOrderCny, 2)}，模型成本占收入约 **${((a.avgCostCny / r.assumed.revenuePerOrderCny) * 100).toFixed(1)}%**。`,
    `- 保本线：只要平均每单收入不低于 **${yuan(a.avgCostCny, 3)}**，就能覆盖 AI token 成本；若按平台抽成 ${Math.round(r.roi.commissionRate * 100)}% 计，订单金额不低于约 **${r.roi.breakEvenOrderCny === null ? "—" : yuan(r.roi.breakEvenOrderCny, 2)}**。`, "");
  lines.push("## 五、结论与提醒", "",
    `1. 在“每单收入 ${yuan(r.assumed.revenuePerOrderCny, 2)}、只算 token、服务器和人工忽略不计”的口径下，AI 投入产出比约 **${a.ratio === null ? "—" : `${a.ratio.toFixed(0)} 倍`}**，模型成本不是主要成本项。`,
    "2. **最费 token 的是建单规划（Agent）**，主要来自规划循环的多轮调用；已把“做完就结束”写入阶段提示词并加了重复调用检测，后续应下降。",
    "3. 数据含大量测试订单和重复调试，真实运营的每单成本需要用真实订单重新统计；估算单价需要换成实际账单价格。",
    "4. 未计入：服务器、数据库、对象存储、人工审核与客服、支付手续费；这些在真实运营里可能比 token 更大。",
    "5. 后台页面：`/admin/usage`（侧栏“AI 用量与成本”），实时刷新；本文件由 `pnpm exec tsx scripts/usage-summary.ts` 生成。", "");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, lines.join("\n"));
  console.log(`已生成：${out}`);
  process.exit(0);
}
main();
