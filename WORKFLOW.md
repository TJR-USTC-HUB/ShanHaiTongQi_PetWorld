# 协作流程

核心原则：聊天里的 Claude、服务器上的 Codex、本地文件夹三者之间没有自动同步，**文件是唯一的交接介质**。每类信息只有一个事实来源。

## 角色

- **Claude（聊天，本地项目文件夹）**：调研、规划、读结果、定下一步、维护记忆。写 `docs/plan.md`、`docs/memory/*`、`docs/research/*`、`docs/spec/*`、`docs/tasks/*`。
- **Codex（服务器）**：写代码、跑测试和评测。只执行 `docs/plan.md` 的"当前步骤"，写 `docs/progress.md` 和 `experiments/EXP-*/`。
- **用户**：拍板决策、触发同步、去找真实的店主和喂养师。

## 每轮循环

1. **规划（Claude）**：读 `docs/memory/`、`docs/progress.md` 顶部、最新的 `experiments/EXP-*/README.md`；对照上一步的验收标准判断结果；把新决定追加到 `decisions.md`；改写 `plan.md` 的"当前步骤"。
2. **执行（Codex）**：用户在服务器上让 Codex 读 `AGENTS.md` 和 `docs/plan.md` 并执行。提示词见 `docs/codex-prompts.md`。
3. **同步**：优先用 git（服务器 push，本地 pull）；否则运行 `scripts/sync_from_server.sh <host> <远端路径>`。
4. **复盘**：回到第 1 步。

## 两人并行开发（冲刺期）

- 开发者甲（集成负责人）和开发者乙各开自己的 Codex 会话，分支 `lane-care`、`lane-social`。分工和共享文件归属见 `AGENTS.md` 与 `docs/spec/补充约定-2026-11-13.md`。
- F0 的甲、乙两部分都合入 `main` 后，才开始后面的任务包。
- 每个任务包做完就合入 `main` 并 push；追加 `progress.md` 前先 `git pull --rebase`。
- 要改对方拥有的文件，写在 `progress.md` 的"需要甲合并 / 需要乙合并"。
- 检查点见 `docs/plan.md`。

## 规则

- `docs/progress.md` 只追加，不改写已有内容；实验 README 里的数字不改。
- 放弃的步骤移到 `plan.md` 的"已放弃"并写原因。
- 调研结果存 `docs/research/<标题>.md`，结论落到 `plan.md` 和 `decisions.md`。
- 一步只有一个可验证的目标。验收标准写成能执行的命令或能点击的路径。
- Codex 不改 `docs/plan.md`、`docs/memory/`、`docs/spec/`、`docs/tasks/`（F8 要求新建的 `docs/demo-script.md` 除外）。发现规格有问题，写在 `progress.md` 的"需要 Claude 或用户决定"里。
