import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { getBookingForUser, transitionBooking } from "@/server/service";

const actionSchema = z.object({ action: z.enum(["confirm", "decline", "in_service", "cancelled"]) });
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const { id } = await context.params; return jsonOk({ booking: await getBookingForUser(id, user.id) }); } catch (error) { return handleError(error); } }
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) { try { const user = await requireCurrentUser(); const input = actionSchema.parse(await request.json()); const { id } = await context.params; const next = input.action === "confirm" ? "confirmed" : input.action === "decline" ? "declined" : input.action; const booking = await transitionBooking(id, user.id, next); return jsonOk({ booking }); } catch (error) { return handleError(error); } }
