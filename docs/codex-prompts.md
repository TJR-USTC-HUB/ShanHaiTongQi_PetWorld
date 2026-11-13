# 给 Codex 的提示词（两人开发版，2026-11-13）

用法：整段粘贴到 Codex。Codex 会自动读取根目录的 `AGENTS.md`。
之前各版提示词都已作废。

---

## 一、开发者甲（集成负责人）

### 甲-1 恢复：回复 Codex 提出的问题（粘到现有会话）

```
基线确认，并回答你提出的问题。请先把我更新过的文件纳入仓库，再继续。

我已经把更新包解压覆盖到项目根目录，变更的文件是：AGENTS.md、docs/plan.md、docs/codex-prompts.md、docs/progress.md、docs/memory/decisions.md、docs/tasks/F0–F8、新增 docs/spec/补充约定-2026-11-13.md。请执行 git status 确认，然后提交为 "F0-0: 补充约定与两人分工"。

你的 7 个问题在 docs/spec/补充约定-2026-11-13.md 里都有答案，请通读。要点：
1. 必演示的主链是两条；方案 5.2 加 5.3 合起来算"社交互助"一条。
2. PetEvent 只有 care_entry、service_completed、activity_attended 三种 type，带 (petId, type, refType, refId) 唯一约束，recordPetEvent() 幂等。
3. 活动由报名者本人点"我去了"确认，为报名时选的那只宠物写一条事件。
4. 专业商家只来自 seed，/admin 只做列表和上下架；没有绑定账号的商家不显示预约入口。
5. 本轮产品内不做付费页，plan.md 已不再引用旧任务卡。
6. F0 的 docker-compose.yml 只含 db；F8 另建 docker-compose.prod.yml，不改 F0 的文件。
7. 远程仓库：我会告诉你地址。请执行
   git remote add origin <仓库地址>
   git branch -M main
   git push -u origin main

环境：开发机是 Windows。数据库不强制用 Docker，只要 DATABASE_URL 能连上一个 PostgreSQL 即可；我会用【Docker Desktop / 本机安装的 PostgreSQL】，连接串写在 .env。package.json 的脚本请保证跨平台。

现在是两人开发：你是开发者甲（集成负责人）。分工见 AGENTS.md 和 docs/plan.md。

做完上面的提交和推送后，用不超过 8 行告诉我：还有没有未解决的矛盾，以及 F0-甲 你打算先建哪些文件。然后等我发下一条指令。
```

### 甲-2 F0-甲（在 main 上）

```
你是开发者甲。请按 AGENTS.md 的流程执行 docs/tasks/F0-共同基础.md 的"F0-甲"部分。

要点：
- 第 1、2 项（骨架、目录、.gitignore、docker-compose.yml 只含 db）请在 30 分钟内完成并 push，然后告诉我，我通知开发者乙开始。之后不要改 src/styles/tokens.css、src/components/ui、布局和导航，这些归乙。
- 一次建完方案第 7.1 节的全部表和第 7.2 节的唯一约束。PetEvent 按补充约定第 2 节。之后原则上不再改表，请把字段想全。
- recordPetEvent() 是写 PetEvent 的唯一入口，要幂等，并写测试。
- 权限函数、公开字段白名单、状态枚举都放在共享位置，写进 progress.md 的"共享接口清单"。
- 没有任何模型密钥时 dev、test、e2e 都要能跑。测试用 DATABASE_URL_TEST。

先给我不超过 10 行的实施计划，然后直接开始。完成后逐条运行验收并如实汇报。
```

### 甲-3 任务包通用（F1、F3、F4 依次使用，改方括号）

```
你是开发者甲，分支 lane-care。执行任务包 [F1 / F3 / F4]，任务卡 docs/tasks/[文件名]。

请按 AGENTS.md 的流程工作：
1. git pull --rebase origin main；读任务卡、docs/spec/补充约定-2026-11-13.md、任务卡"先读"列出的方案章节、docs/progress.md 顶部三条记录。
2. 给我不超过 10 行的实施计划，然后直接开始。
3. 只做这个任务包。src/styles/tokens.css、src/components/ui、布局和导航归开发者乙；需要改就写进 progress.md 的"需要乙合并"，先用现有组件继续。
4. 通过领域服务函数调用其他模块，不直接读写别的模块的表。AI 的写操作只产生草稿。
5. 不许伪实现：点了没反应的按钮、只改前端状态的订单都不算完成。
6. 没有密钥时用 fake 跑通，并在界面上如实标明。
7. 完成后逐条运行任务卡的验收和 pnpm lint && pnpm typecheck && pnpm test && pnpm e2e，记下真实输出。
8. 在 docs/progress.md 顶部追加记录，commit，rebase 后合入 main 并 push。
9. 用中文汇报：每条验收是否通过、哪些只在 fake 下跑过、遗留问题、需要乙合并和需要我决定的事。

方案有矛盾或缺信息时不要自己决定，写进"需要决定"，按最保守的理解继续。数字必须来自真实运行。
```

甲的补充提示（可选，粘在后面）：

- **F1**：`公开宠物信息必须走独立查询和字段白名单。请提供 getPublicPet 和 getPetCareContext 两个函数给其他任务包用，并写测试证明换一个 petId 或未登录都拿不到私有字段。`
- **F3**：`只有 approved 的照护者能出现在目录和匹配里，请写测试。审核状态只写"资料人工审核"。专业商家只来自 seed；没有绑定账号的不显示预约入口，接口也要拒绝。不出现支付入口。`
- **F4**：`这是最重要的主链，请做得最扎实。sourceRef 在服务端校验真实存在且属于这只宠物。状态机非法跳转要报错。签到和报告提交要幂等。报告经照护者确认后宠主才可见。订单完成时在同一事务里写 service_completed 事件。请用两个浏览器上下文写完整的端到端测试。`

---

## 二、开发者乙

### 乙-1 加入项目并做 F0-乙

等甲通知"骨架已推送"后再开始。

```
你是开发者乙，加入一个已有的项目。请先做准备：

1. 克隆仓库 <仓库地址>，通读 AGENTS.md、docs/plan.md、docs/spec/补充约定-2026-11-13.md、docs/spec/山海同栖-MVP执行方案-V3.0-FINAL.md。docs/spec/_旧版 和 docs/tasks/_旧版 已作废，不要读。
2. 检查 node、pnpm 是否可用；确认 .env 里的 DATABASE_URL 能连上本机的 PostgreSQL（我用的是【Docker Desktop / 本机安装的 PostgreSQL】）。缺什么告诉我，不要自行安装系统级软件。
3. 新建分支 lane-social。
4. 用不超过 10 行复述：两条必演示的主链、PetEvent 的三种 type、哪些共享文件归你、哪些归甲、你被禁止做的事。

然后执行 docs/tasks/F0-共同基础.md 的"F0-乙"部分：
- 你拥有 src/styles/tokens.css、src/components/ui、布局和底部导航。设计令牌取自 docs/spec/05-界面设计.md 第 2 节，颜色只用令牌。
- 不要改 prisma/schema.prisma、src/server/auth、src/lib/schemas、src/server/pets/events，这些归甲。甲的接口还没好时，先按 docs/progress.md 的"共享接口清单"或任务卡写调用，并在 progress.md 说明哪些等甲。
- 方案第 3.2 节的所有路由都要有带空状态的空壳页面，不能有点了没反应的按钮。
- 基准视口 390×844，320–430px 不横向溢出。

完成后运行 pnpm lint && pnpm typecheck && pnpm test && pnpm e2e，在 docs/progress.md 顶部追加记录，rebase 后合入 main 并 push，然后如实汇报。
```

### 乙-2 任务包通用（F6、F5、F7、F2 依次使用，改方括号）

```
你是开发者乙，分支 lane-social。执行任务包 [F6 / F5 / F7 / F2]，任务卡 docs/tasks/[文件名]。

请按 AGENTS.md 的流程工作：
1. git pull --rebase origin main；读任务卡、docs/spec/补充约定-2026-11-13.md、任务卡"先读"列出的方案章节、docs/progress.md 顶部三条记录（特别是"共享接口清单"）。
2. 给我不超过 10 行的实施计划，然后直接开始。
3. 只做这个任务包。prisma/schema.prisma、src/server/auth、src/lib/schemas、src/server/pets/events 归开发者甲；需要改就写进 progress.md 的"需要甲合并"，先用现有接口继续。
4. 通过领域服务函数调用其他模块，不直接读写别的模块的表。AI 的写操作只产生草稿。
5. 不许伪实现：不写库的消息、点了没反应的按钮都不算完成。
6. 没有密钥时用 fake 跑通，并在界面上如实标明。
7. 完成后逐条运行任务卡的验收和 pnpm lint && pnpm typecheck && pnpm test && pnpm e2e，记下真实输出。
8. 在 docs/progress.md 顶部追加记录，commit，rebase 后合入 main 并 push。
9. 用中文汇报：每条验收是否通过、哪些只在 fake 下跑过、遗留问题、需要甲合并和需要我决定的事。

方案有矛盾或缺信息时不要自己决定，写进"需要决定"，按最保守的理解继续。数字必须来自真实运行。
```

乙的补充提示（可选，粘在后面）：

- **F6**：`严格按任务卡顺序做：先私信，再给活动群用的函数。普通群有余力才做，不做时界面不出现建群入口。每个读写接口都校验成员身份，猜消息 ID 也读不到。用数据库加轮询。`
- **F5**：`帖子、评论、点赞不写 PetEvent，不读私有养护资料。公开宠物信息只用甲提供的 getPublicPet。公开接口的响应请写测试确认不含地址、电话、养护和健康字段。拉黑后给消息模块提供 canContact 检查。`
- **F7**：`报名不等于参加：只有报名者本人点"我去了"才写 activity_attended，规则见补充约定第 3 节。取消报名立即失去活动群权限。互助页面不出现"平台担保"。转为照护预约只生成草稿；未通过审核的响应者不能成为正式接单方。`
- **F2**：`做轻。只要快速记录、站内提醒、能读档案的助手、一句话转待确认记录。保存记录时在同一事务里写 care_entry 事件。不做多来源抽取、事实版本、七天计划。时间紧时只保留快速记录和时间线回写。`

---

## 三、两人共用

### 检查点（周六 12:00、周日 12:00、周日 22:00，由甲发）

```
现在是检查点。请不要改任何代码，只做盘点：

1. 在 main 上运行 pnpm lint && pnpm typecheck && pnpm test && pnpm e2e，报告真实结果。
2. 对照 docs/plan.md 的"检查点"，判断本检查点是否达到，证据是什么。
3. 列出 E01–E14 中已通过、未通过、未开始的条目。
4. 按方案第 9.4 节的降级顺序，建议现在该缩减什么，各能省多少工作。
5. 列出演示时最可能出问题的 3 个地方。

只输出结论，等我决定。
```

### F8 集成与验收（周日，两人各发一段）

甲：
```
你是开发者甲，在 main 上执行 docs/tasks/F8-集成与验收.md 的第 1、2、3、6、7 项：合并、四条跨模块联动、边界用例测试、部署（新建 Dockerfile 和 docker-compose.prod.yml，不改 docker-compose.yml）、真实模型样例。不加新功能。完成后运行全部检查命令，在 docs/progress.md 追加记录并 push。真实模型没跑过的不许写通过。
```

乙：
```
你是开发者乙，在 main 上执行 docs/tasks/F8-集成与验收.md 的第 4、5、8、9、10 项：演示数据与一键重置、"关于"页、README 和已知问题列表、docs/demo-script.md、E01–E14 对照表。对照表每条写通过、未通过或未运行，并给出测试名或手动步骤，不许估计。完成后运行全部检查命令，在 docs/progress.md 追加记录并 push。
```

### 自查（每个任务包做完后，另开一个会话）

```
请以审查者的身份检查最近一次合入 main 的提交，不要修改任何文件，只输出问题清单：

1. 对照对应任务卡的验收，实际运行命令，逐条判断是否真的满足。
2. 找权限漏洞：换一个账号或不登录，能否读到或改到别人的宠物、养护记录、订单、报告、照片、会话。
3. 找伪实现：只改前端状态、写死的数据、不写库的消息、fake 冒充真实模型、"实名认证"等不实标识。
4. 找规则违反：绕过 recordPetEvent 写事件；出现三种以外的事件类型；报名、聊天、帖子写了事件；AI 结果未经确认就保存；把完整 Pet 发给公开页面；未校验的 sourceRef；改了对方拥有的共享文件。
5. 在 390px 下打开相关页面，列出溢出、点击区域过小、缺少加载/空/错误状态、点了没反应的按钮。

按严重程度排序，每条写：文件和行号、问题、复现方法、建议改法。
```

### 修复

```
请修复下面的问题。先写一条能复现的失败测试，再改代码让它通过；不要重构无关代码。修完运行 pnpm lint && pnpm typecheck && pnpm test && pnpm e2e，在 docs/progress.md 顶部追加记录，合入 main 并 push。

问题：
<粘贴问题描述、复现步骤、期望结果>
```
