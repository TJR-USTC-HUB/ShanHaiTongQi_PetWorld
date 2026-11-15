import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { type AgentStage } from "../tools";

const frontMatterSchema = z.object({
  name: z.string().min(1), description: z.string().min(1), stage: z.string(), allowedTools: z.string(), maxSteps: z.coerce.number().int().positive().max(20),
}).strict();
export type AgentSkill = z.infer<typeof frontMatterSchema> & { body: string; versionHash: string; allowedToolNames: string[] };

const root = path.join(process.cwd(), "src/server/agent/skills");
export async function loadSkill(stage: AgentStage): Promise<AgentSkill> {
  const file = path.join(root, stage, "SKILL.md");
  const raw = await readFile(file, "utf8");
  const normalized = raw.replace(/\r\n?/g, "\n");
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error("AGENT_SKILL_INVALID_FRONTMATTER");
  const fields = Object.fromEntries(match[1].split("\n").filter(Boolean).map((line) => {
    const index = line.indexOf(":");
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
  }));
  const parsed = frontMatterSchema.parse(fields);
  if (parsed.stage !== stage) throw new Error("AGENT_SKILL_STAGE_MISMATCH");
  const body = match[2].trim();
  return { ...parsed, body, versionHash: createHash("sha256").update(raw).digest("hex"), allowedToolNames: parsed.allowedTools.split(",").map((value) => value.trim()).filter(Boolean) };
}
