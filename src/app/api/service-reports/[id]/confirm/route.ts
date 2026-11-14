import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { confirmServiceReportById } from "@/server/service";
const summarySchema = z.object({ summary: z.string().trim().min(1).max(4000).optional() });
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; const body = summarySchema.parse(await request.json().catch(() => ({}))); const report = await confirmServiceReportById(id, user.id, body.summary); return jsonOk({ report }); } catch (error) { return handleError(error); } }
