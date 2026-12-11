# 山海同栖——让每只宠物成为自己世界的主角（代号 pet-world）

> **当前对接基线：`feat/local-integrated-review-20261210`（2026-12-11 整合提交）。** 换电脑/换AI请先读 [当前整合版本功能与防回退说明](docs/handoff/当前整合版本功能与防回退说明-20261211.md)，再读 [外部资源与AI接入清单](docs/handoff/外部资源与AI接入.md)。**本次仅推送特性分支，不是正式发布；未合 `main`、未部署。**
>
> 历史状态：[2026-12-09 暂停交接快照](docs/handoff/接手开发.md)（旧分支 `feat/complete-mobile-admin-20261209`）仅作历史保留，`接手开发.md` 现为 12-09 旧快照安装参考，不作为当前入口。

AI 驱动的宠物可信照护与服务平台。品牌愿景：让每只宠物成为自己世界的主角。参加 OPC 模式创新赛道 48 小时挑战。

## 从哪里看起

| 想知道 | 看这个文件 |
|---|---|
| 新成员配置开发环境 | `docs/环境配置.md` |
| **产品与技术基线** | `docs/spec/山海同栖-开发基线-V1.3.md` |
| **现有仓库怎么接到基线上、分工** | `docs/spec/适配约定-2026-11-14.md` |
| 背景流程总览、甲和乙各自的提示词 | `docs/prompts/` |
| 任务卡 | `docs/tasks/A-产品系统.md`、`docs/tasks/B-AI与核验.md` |
| 现在该做哪一步、关口 | `docs/plan.md` |
| 做了什么、结果如何 | `docs/progress.md`（最新的在最上面） |
| 设计令牌 | `docs/spec/05-界面设计.md` 第 2 节 |
| 技术安全要求 | `docs/spec/06-合规与安全.md` 第 2 节 |
| 长期事实和约束 | `docs/memory/context.md` |
| 为什么这么定 | `docs/memory/decisions.md` |
| 前期调研报告 | `docs/research/` |
| 已作废的旧文件 | 各 `_旧版/` 目录（不要执行） |

## 怎么协作

见 `WORKFLOW.md`。一句话：Claude 写计划，Codex 按计划写代码，文件是唯一的交接方式。

- 给 Codex 的规则：`AGENTS.md`
- 给 Claude 的规则：`CLAUDE.md`
