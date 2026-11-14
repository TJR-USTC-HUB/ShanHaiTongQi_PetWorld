import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { listIdentityHistory } from "@/server/identity/history";

const querySchema = z.object({ mode: z.enum(["owner", "sitter"]).default("owner") });

export async function GET(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const mode = querySchema.parse({ mode: request.nextUrl.searchParams.get("mode") ?? undefined }).mode;
    return jsonOk(await listIdentityHistory(user.id, mode));
  } catch (error) { return handleError(error); }
}
