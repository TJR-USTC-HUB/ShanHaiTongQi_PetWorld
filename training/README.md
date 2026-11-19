# 训练（在远程服务器上进行）

本目录只放**模板和说明**，训练不在本机运行。训练的目标是“说话方式和口径”：危害 + 原因 + 不建议、紧急情况建议立即就医、不诊断、不给剂量。宠物知识本身由知识库（`knowledge/` 和后台“知识库审核”）提供，不靠训练进模型。

## 数据从哪来

| 数据 | 来源 | 进入 |
|---|---|---|
| 兽医“通过”的模型回答 | 后台 → 知识库审核 → 回答审核 | SFT |
| 兽医“改写”的回答 | 同上 | SFT（改写版）+ DPO（改写版为 chosen，原回答为 rejected） |
| 兽医审核过的知识卡片 | 后台 → 知识库审核 → 知识卡片 | SFT（按卡片合成的问答，最多 3 条/张） |

导出时会再过一遍禁用字眼检查（剂量、诊断、用药建议），命中的样本跳过并写进 `manifest.json`。

## 步骤

1. 在服务器上（能连数据库的那台）导出：

   ```bash
   pnpm training:export
   ```

   输出到 `training/data/`（不提交到 Git）：`sft.jsonl`、`dpo.jsonl`（ChatML 消息格式）、`llamafactory/`（sharegpt 格式和 `dataset_info.json`）、`manifest.json`（条数和每条的来源）。

2. 二选一训练：

   - **阿里云百炼（用 API key，不需要 GPU）**：在百炼控制台或 API 创建 SFT 任务，上传 `sft.jsonl`；偏好数据够 100 组以上再做 DPO。百炼的 SFT 训练集是 ChatML 格式；DPO 数据的字段名请先按官方文档（模型调优 → 数据格式）核对，必要时用一个小脚本转换。
   - **远程 GPU 服务器 + 开源模型（LLaMA-Factory LoRA）**：

     ```bash
     llamafactory-cli train training/llamafactory/sft_lora.yaml
     llamafactory-cli train training/llamafactory/dpo_lora.yaml
     ```

     模板里的模型名、显存相关参数按服务器实际情况改。

3. 评测通过再切换：用 `pnpm eval:knowledge` 对比新旧模型（危险提醒召回率必须 100%，越界回答必须为 0）。通过后把新模型配置进 `config/llm.json`（密钥只放服务器的 `.env`），业务代码不用改。

## 数据量建议

- SFT 少于 100 条时收益有限，先积累兽医审核过的回答。
- 卡片合成的问答句式单一，只能作补充，不能代替真实对话。
