import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { checkInVisit, submitVisit } from "@/server/service";

const visitSchema = z.object({ action: z.enum(["check_in", "submit"]), clientRequestId: z.string().min(1).max(120), taskResults: z.record(z.boolean()).default({}), note: z.string().max(4000).optional().nullable(), mediaIds: z.array(z.string()).default([]) });
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const input = visitSchema.parse(await request.json()); const { id } = await context.params; const visit = input.action === "check_in" ? await checkInVisit(id, user.id, input.clientRequestId) : await submitVisit({ bookingId: id, providerUserId: user.id, clientRequestId: input.clientRequestId, taskResults: input.taskResults, note: input.note, mediaIds: input.mediaIds }); return jsonOk({ visit }); } catch (error) { return handleError(error); } }
