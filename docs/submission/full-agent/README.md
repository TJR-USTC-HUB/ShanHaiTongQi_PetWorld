# 山海同栖 · 全流程智能体（提交包）

从“主人一句话”到“任务完成总结”的完整智能体：**规划 → 人员对接 → 任务监管 → 完成总结**。
完整项目（含前端、后台）：https://github.com/TJR-USTC-HUB/ShanHaiTongQi_PetWorld ；本包路径与仓库一致，是其中智能体及其依赖的领域服务的快照（不含前端和密钥）。

## 四个阶段与对应文件

| 阶段 | 做什么 | 主要文件 |
|---|---|---|
| ① 规划 | 一句话 → 识别需求/缺项追问 → 宠物建档（每个字段有原话出处）→ 安全与歧义检查（小浣熊干脆面、巧克力、老鼠药…）→ 宠物不舒服的观察规划 → 个性化任务清单与核验项 | `src/server/agent/conversation.ts`、`question-flow.ts`；`src/server/ai/conversation-extractor.ts`、`conversation-reply.ts`、`request-safety.ts`、`health-plan.ts`、`care-contract.ts`；技能 `src/server/agent/skills/intake-planning/` |
| ② 人员对接 | 按物种/服务类型/区域推荐宠托师（专科优先、全能兜底、同类按距离，并写出理由）；服务方看到推荐单、确认报价与协议后接单 | `src/server/orders/state-machine.ts`（推荐）、`product-system.ts`（推荐单、接单）、`contract-review.ts`；`src/server/providers/`；`src/lib/contracts/service-type.ts`（物种/服务覆盖判断） |
| ③ 任务监管 | 到场定位、现拍证据（一次性采集凭据、SHA-256、水印展示图）、拍摄时间核对、遛狗轨迹；规则核验 + 视觉模型核验（空碗指出问题、满碗通过）；缺证/矛盾自动开工单、请求补证、重验；主人可确认或撤回 | `src/server/orders/fulfillment.ts`、`evidence.ts`、`capture-time.ts`、`walk-track.ts`；`src/server/ai/vision.ts`、`model-ops.ts`；`src/server/agent/workflow-runner.ts`、`tools/registry.ts`；技能 `skills/verification/` |
| ④ 完成总结 | 签退后汇总逐项完成情况，生成报告与 AI 总结（只陈述证据能支持的结论）；主人验收、模拟付款、会话归档进历史 | `src/server/orders/fulfillment.ts`（报告）、`src/server/ai/model-ops.ts`（总结）；`skills/summary/`；`src/server/orders/wallet.ts`、`src/server/conversation/session-lifecycle.ts` |

公共部分：`src/server/agent/coordinator.ts`（工具调用、脱敏、审计）、`execution-store.ts`（幂等）、`src/server/ai/llm.ts`（统一模型适配与用量）、`src/lib/contracts/`（契约）、`config/llm.json`（模型路由，密钥只在 `.env`，本包不含）、`prisma/schema.prisma`（数据模型）。

## 设计要点

1. **模型为主，规则兜底**：模型凭自身知识判断（含特种宠物），规则只在无模型时兜底；输出含诊断、药物剂量等会被丢弃回规则结果。
2. **AI 不代人确认**：价格、协议、接单、验收、付款都由真实用户点击；AI 只写草案、任务、核验记录、工单、通知、报告草案。
3. **不下超出证据的结论**：定位只说“在约定区域附近”；图片只说“与任务相关”；不做疾病诊断和药物剂量建议。
4. **每次工具调用有真实数据库副作用和审计日志**；工具失败不记成功；所有写接口幂等。
5. **没有密钥也能跑**：`fake` 模式下单测和 e2e 全部可跑。

## 运行（在完整仓库里）

```bash
pnpm install && pnpm test        # 单测（fake 模型）
pnpm exec tsx evals/planning/probe.ts --base=http://127.0.0.1:3000 "我要喂我的狗巧克力，明天中午12点"
```

## 文档

`docs/规划能力-边界用例与结果.md`（规划边界用例）、`docs/AI用量与投入产出总结.md`（token 与成本）、`docs/演示脚本-两只猫一句话发布.md`、`docs/完整演示剧本-从登录到完成.md`、`docs/会话归档协议.md`、`docs/山海同栖-开发基线-V1.3.md`（产品与技术基线）。
