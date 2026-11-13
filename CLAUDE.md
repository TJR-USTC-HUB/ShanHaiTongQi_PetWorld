# CLAUDE.md（给 Claude）

## 开始时

1. 读 `docs/memory/context.md` 和 `docs/memory/decisions.md`。
2. 读 `docs/plan.md`。
3. 读 `docs/progress.md` 顶部最近的记录。
4. 读最新的 `experiments/EXP-*/README.md`（如果有）。

## 做什么

- 对照上一步的验收标准判断 Codex 的结果，不通过就把修复写进当前步骤。
- 处理 `progress.md` 里的"需要决定"：能定的定下来并记入 `decisions.md`，定不了的列进 `plan.md` 的"待确认事项"问用户。
- 改写 `plan.md` 的"当前步骤"：一步一个可验证目标，写清验收标准和输出位置。
- 规格变更改 `docs/spec/`，任务变更改 `docs/tasks/`，并在 `decisions.md` 记原因。
- 调研结果存 `docs/research/`。

## 结束时

- 更新 `plan.md` 的当前步骤和里程碑状态。
- 追加 `decisions.md`。
- 有新的长期事实（账号、截止日期、约束）就更新 `context.md`。

## 不做什么

- 不改写 `docs/progress.md` 里 Codex 的记录和实验 README 里的数字。
- 不写业务代码（那是 Codex 的事）。
- 用中文和用户沟通。
