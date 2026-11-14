import { sourceRefSchema, type SourceRef } from "@/lib/schemas";
import { z } from "zod";
export type CarePlanTask = { id: string; title: string; instruction: string; sourceRef: SourceRef; origin: "confirmed_profile" | "general_guidance" };
export type CarePlanDraft = { tasks: CarePlanTask[]; mode: "fake" | "real"; model?: string };
export interface CarePlanAdapter { generate(input: { petName: string; profile: Record<string, unknown> }): Promise<CarePlanDraft>; }
export class FakeCarePlanAdapter implements CarePlanAdapter { async generate(input: { petName: string; profile: Record<string, unknown> }): Promise<CarePlanDraft> { const hasDiet = typeof input.profile.diet === "string"; const sourceRef = sourceRefSchema.parse({ kind: hasDiet ? "pet_profile" : "general_guidance", path: "diet", displayLabel: hasDiet ? `${input.petName}的饮食习惯` : "通用照护建议" }); return { mode: "fake", tasks: [{ id: "task-feed", title: "按确认的安排喂食", instruction: hasDiet ? String(input.profile.diet) : "请按主人确认的饮食安排执行", sourceRef, origin: hasDiet ? "confirmed_profile" : "general_guidance" }, { id: "task-check", title: "记录状态变化", instruction: "完成后记录实际情况，有异常及时联系主人或兽医。", sourceRef: sourceRefSchema.parse({ kind: "general_guidance", path: "care", displayLabel: "通用照护建议" }), origin: "general_guidance" }] }; } }
const realResponseSchema = z.object({ tasks: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), instruction: z.string().min(1), sourceRef: sourceRefSchema, origin: z.enum(["confirmed_profile", "general_guidance"]).optional() })).min(1) });

export class RealCarePlanAdapter implements CarePlanAdapter {
  async generate(input: { petName: string; profile: Record<string, unknown> }): Promise<CarePlanDraft> {
    const endpoint = process.env.AI_BASE_URL; const apiKey = process.env.AI_API_KEY; const model = process.env.AI_MODEL;
    if (!endpoint || !apiKey || !model) throw new Error("AI_REAL_CONFIG_MISSING");
    const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ model, input: { petName: input.petName, profile: input.profile }, instructions: "只返回 JSON：{tasks:[{id,title,instruction,sourceRef,origin}]}；sourceRef 必须来自输入档案或 general_guidance。" }) });
    if (!response.ok) throw new Error(`AI_HTTP_${response.status}`);
    const body = await response.json();
    const candidate = body?.data ?? body;
    const content = body?.choices?.[0]?.message?.content;
    const parsed = realResponseSchema.safeParse(content ? JSON.parse(content) : candidate);
    if (!parsed.success) throw new Error("AI_INVALID_JSON");
    return { mode: "real", model, tasks: parsed.data.tasks.map((task) => ({ ...task, origin: task.origin ?? "general_guidance" })) };
  }
}

export function getCarePlanAdapter(): CarePlanAdapter { return process.env.AI_MODE === "real" ? new RealCarePlanAdapter() : new FakeCarePlanAdapter(); }
