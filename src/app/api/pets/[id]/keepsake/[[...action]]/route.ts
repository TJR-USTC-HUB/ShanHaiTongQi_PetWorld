import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { assertNoIdentityOverride, requireCurrentUser, V5ApiError, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { getTwin, pocketState, requireRequestKey } from "@/server/pocket/service";
import { createKeepsakeRebuild, keepsakeManifest, processKeepsakeRebuild } from "@/server/pocket/keepsake";
import { interactWithPocket } from "@/server/pocket/interaction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; action?: string[] }> };
export async function GET(_request: Request, context: Context) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, action = [] } = await context.params;
    if (action.length) throw new V5ApiError("NOT_FOUND", "功能入口不存在", 404);
    const { twin } = await getTwin(id, user.id);
    if (!twin.keepsakeEnabledAt) throw new V5ApiError("KEEPSAKE_NOT_ENABLED", "请先由主人开启星海时光馆", 409);
    return v5JsonOk(keepsakeManifest(await pocketState(id, user.id)), traceId);
  } catch (error) { return v5JsonError(error, traceId); }
}
export async function POST(request: Request, context: Context) {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const { id, action = [] } = await context.params;
    const key = requireRequestKey(request);
    const body: unknown = await request.json(); assertNoIdentityOverride(body);
    if (action.length === 1 && action[0] === "rebuild") {
      const job = await createKeepsakeRebuild(id, user.id, body, key);
      after(() => processKeepsakeRebuild(job.id));
      return v5JsonOk(job, traceId, 202);
    }
    if (action.length === 1 && action[0] === "voice-interact") {
      const { twin } = await getTwin(id, user.id);
      if (!twin.keepsakeEnabledAt || twin.mode !== "KEEPSAKE") throw new V5ApiError("KEEPSAKE_NOT_ENABLED", "请先由主人进入星海时光馆", 409);
      return v5JsonOk(await interactWithPocket(id, user.id, body, key), traceId);
    }
    throw new V5ApiError("NOT_FOUND", "功能入口不存在", 404);
  } catch (error) { return v5JsonError(error, traceId); }
}
