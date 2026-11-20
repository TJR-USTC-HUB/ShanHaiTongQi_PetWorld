import { readFileSync } from "node:fs";
import { z } from "zod";
import { ambiguityTermSchema, knowledgeCardSchema, lintKnowledgeSet } from "../src/lib/contracts/knowledge";

/** 知识卡片自检：字段、禁用字眼、出处、检索词冲突。pnpm knowledge:lint */
const cards = z.array(knowledgeCardSchema).safeParse(["knowledge/food-hazards.json", "knowledge/symptoms.json"].flatMap((file) => JSON.parse(readFileSync(file, "utf8")) as unknown[]));
const terms = z.array(ambiguityTermSchema).safeParse(JSON.parse(readFileSync("knowledge/ambiguity.json", "utf8")));
if (!cards.success || !terms.success) {
  for (const issue of [...(cards.error?.issues ?? []), ...(terms.error?.issues ?? [])].slice(0, 20)) console.error(`格式错误：${issue.path.join(".")} ${issue.message}`);
  process.exit(1);
}
const problems = lintKnowledgeSet(cards.data, terms.data);
const drafts = cards.data.filter((card) => card.status === "draft").length;
const noSource = cards.data.filter((card) => !card.sources.length).map((card) => card.id);
console.log(`卡片 ${cards.data.length} 张（待审核 ${drafts} 张），歧义词 ${terms.data.length} 个`);
if (noSource.length) console.log(`还没有出处、需要兽医补充的卡片 ${noSource.length} 张：${noSource.join("、")}`);
if (problems.length) { for (const problem of problems) console.error(`✗ ${problem}`); process.exit(1); }
console.log("✓ 自检通过");
