import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { DemoRuntimeError, getDemoRuntimeView, setDemoPassEnabled } from "@/server/demo-runtime";

export const runtime = "nodejs";

export async function GET() {
  try {
    const admin = await requireAdmin();
    const view = await getDemoRuntimeView(admin);
    return jsonOk({ demoRuntime: view });
  } catch (error) {
    return handleError(error);
  }
}

const patchSchema = z.object({
  enabled: z.boolean(),
  idempotencyKey: z.string().trim().min(8).max(120),
}).strict();

export async function PATCH(request: Request) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const body = patchSchema.parse(await request.json());
    const view = await setDemoPassEnabled({
      enabled: body.enabled,
      adminId: admin.id,
      idempotencyKey: body.idempotencyKey,
    });
    return jsonOk({ demoRuntime: view });
  } catch (error) {
    if (error instanceof DemoRuntimeError) {
      return (await import("@/app/api/_utils")).jsonError(error.code, error.message, error.status);
    }
    return handleError(error);
  }
}
