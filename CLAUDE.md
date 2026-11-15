# CLAUDE.md（给 Claude）

本仓库由 Codex 开发，自 2026-11-15 起由 Claude 接手。

## 规则以 AGENTS.md 为准

- 需求依据、分工与归属、核心规则、技术约定、禁止项、完成的定义、`progress.md` 记录格式，全部以 `AGENTS.md` 为准；本文件不重复，也不覆盖它。两者冲突时听 `AGENTS.md`，并把冲突写进 `docs/progress.md` 的"需要决定"。
- 每次开始：读 `AGENTS.md`、`docs/plan.md`、`docs/progress.md` 顶部几条记录；只做用户指定的任务。
- 旧版目录（`docs/spec/_旧版/`、`docs/tasks/_旧版/`、`docs/prompts/_旧版/`）已作废，不读、不执行。

## 记录

- 每次完成一项任务，在 `docs/progress.md` **顶部追加**一条记录，格式见 `AGENTS.md` 末尾。数字必须来自真实命令输出；没跑过就写没跑过。
- 规划、决策、研究类的变更照旧写 `docs/plan.md`、`docs/memory/decisions.md`、`docs/research/`。

## 密钥

- **不读取、不打印 `.env` 里的任何密钥**（含 `cat`、`grep`、`env`、`printenv`、日志回显）。需要知道某项配置是否存在时，只检查"是否已设置"，不输出值。
- 密钥不得出现在代码、文档、日志、提交记录和对话里。

## 使用语言

用中文和用户沟通。
