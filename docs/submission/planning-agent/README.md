# 山海同栖 · 规划智能体（提交包）

宠物照护的“规划智能体”：主人一句话 → 识别需求 → 建档 → 安全/歧义检查 → 个性化任务清单 → 核验与报告。
完整项目（含前端、后台、数据库）：https://github.com/TJR-USTC-HUB/ShanHaiTongQi_PetWorld （本包是其中规划相关部分的快照，路径与仓库一致）。

## 目录

| 路径 | 内容 |
|---|---|
| `src/server/agent/` | 对话编排（`conversation.ts`）、追问流程（`question-flow.ts`）、工作流（`workflow-runner.ts`）、工具与技能（`tools/`、`skills/`） |
| `src/server/ai/conversation-extractor.ts` | 一句话 → 宠物档案 + 需求草稿（模型提取，规则兜底；每个字段必须有原话出处） |
| `src/server/ai/request-safety.ts` | 喂养请求的安全与歧义检查：模型为主、规则兜底；“不建议 + 危害 + 原因”，不说系统不支持 |
| `src/server/ai/health-plan.ts` | 宠物不舒服/喂药的观察规划：不诊断、不给药物剂量，紧急只说立即就医 |
| `src/server/ai/care-contract.ts` | 个性化照护协议（任务清单、核验项、症状观察/按医嘱喂药要点） |
| `src/server/ai/vision.ts`、`llm.ts`、`model-ops.ts` | 视觉核验（Qwen3-VL，备用 Omni）、统一模型适配、用量记录 |
| `src/lib/contracts/` | 契约：对话、协议、物种与服务类型、核验、能力注册 |
| `config/llm.json`、`llm-pricing.json` | 模型路由与计价（密钥只在 `.env`，本包不含） |
| `evals/` | 评测与探针（`planning/probe.ts`：对运行中的服务发一句话，打印回复、追问、草稿） |
| `tests/` | 规划相关单测 |
| `docs/` | 边界用例与结果、AI 用量与投入产出、演示脚本 |

## 设计要点

1. **模型为主，规则兜底**：模型凭自身知识判断（含特种宠物），规则只在无模型时兜底；任何输出含诊断、药物剂量、“无需就医”等会被丢弃回规则计划。
2. **不信模型的事实**：宠物与需求字段必须能在主人原话里找到出处；价格、协议、接单、付款都由真实用户点击，AI 只写草案。
3. **宠物不舒服**：只做观察规划（看什么、记什么、何时必须就医）并沿用上门喂养的订单链路推荐宠托师；不做疾病诊断。
4. **没有密钥也能跑**：`fake` 模式下单测和 e2e 全部可跑。

## 运行（在完整仓库里）

```bash
pnpm install && pnpm test                  # 单测（fake 模型）
pnpm exec tsx evals/planning/probe.ts --base=http://127.0.0.1:3000 "我要喂我的狗巧克力，明天中午12点"
```

## 真实模型手测结果

见 `docs/规划能力-边界用例与结果.md`（小浣熊/干脆面、叫鹦鹉的斗鱼、狗巧克力、老鼠药、症状观察等 10 条）。
