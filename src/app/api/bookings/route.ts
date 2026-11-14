import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonError } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { assertBookableProvider } from "@/server/providers";

const bookingGuardSchema = z.object({ providerId: z.string().min(1) });

/** F3 owns the provider guard; request/plan/booking creation is implemented by F4. */
export async function POST(request: NextRequest) {
  try {
    await requireCurrentUser();
    const { providerId } = bookingGuardSchema.parse(await request.json());
    await assertBookableProvider(providerId);
    return jsonError("CONFLICT", "预约创建将在 F4 任务包接入", 409);
  } catch (error) { return handleError(error); }
}
