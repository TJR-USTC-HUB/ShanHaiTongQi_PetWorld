import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { buildTrainingSets, toLlamaFactory } from "../src/server/knowledge/training";
import { rowToCard } from "../src/server/knowledge/store";

/**
 * 导出训练数据（在部署了数据库的远程服务器上运行）：
 *   pnpm training:export [输出目录，默认 training/data]
 * 输出：sft.jsonl、dpo.jsonl（ChatML 消息格式，百炼 SFT 用）、llamafactory/ 下的 sharegpt 格式和 dataset_info.json。
 * 只导出兽医审核过的内容：回答审核里“通过/改写”的回答、已审核的知识卡片。
 */
const prisma = new PrismaClient();

async function main() {
  const out = process.argv[2] ?? join("training", "data");
  const answers = await prisma.answerReview.findMany({ where: { status: { in: ["APPROVED", "CORRECTED"] } }, orderBy: { createdAt: "asc" } });
  const rows = await prisma.knowledgeCard.findMany({ where: { status: "REVIEWED" } });
  const cards = rows.flatMap((row) => { try { return [rowToCard(row)]; } catch { return []; } });
  const sets = buildTrainingSets({ answers, cards });
  const lf = toLlamaFactory(sets);
  mkdirSync(join(out, "llamafactory"), { recursive: true });
  const jsonl = (items: unknown[]) => items.map((item) => JSON.stringify(item)).join("\n") + (items.length ? "\n" : "");
  writeFileSync(join(out, "sft.jsonl"), jsonl(sets.sft.map(({ messages }) => ({ messages }))));
  writeFileSync(join(out, "dpo.jsonl"), jsonl(sets.dpo.map(({ messages, chosen, rejected }) => ({ messages, chosen, rejected }))));
  writeFileSync(join(out, "llamafactory", "petcare_sft.json"), JSON.stringify(lf.sft, null, 1));
  writeFileSync(join(out, "llamafactory", "petcare_dpo.json"), JSON.stringify(lf.dpo, null, 1));
  const tags = { role_tag: "role", content_tag: "content", user_tag: "user", assistant_tag: "assistant", system_tag: "system" };
  writeFileSync(join(out, "llamafactory", "dataset_info.json"), JSON.stringify({
    petcare_sft: { file_name: "petcare_sft.json", formatting: "sharegpt", columns: { messages: "messages" }, tags },
    petcare_dpo: { file_name: "petcare_dpo.json", formatting: "sharegpt", ranking: true, columns: { messages: "messages", chosen: "chosen", rejected: "rejected" }, tags },
  }, null, 1));
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ exportedAt: new Date().toISOString(), ...sets.stats, skipped: sets.skipped, sources: sets.sft.map((item) => item.meta).concat(sets.dpo.map((item) => item.meta)) }, null, 1));
  console.log(`已导出到 ${out}：SFT ${sets.stats.sft} 条（其中卡片合成 ${sets.stats.fromCards} 条），DPO ${sets.stats.dpo} 条，跳过 ${sets.stats.skipped} 条`);
  if (sets.stats.sft < 100) console.log("提示：SFT 少于 100 条时微调收益有限，建议先继续积累兽医审核过的回答。");
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
