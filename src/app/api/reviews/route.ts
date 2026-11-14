import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createReview } from "@/server/service";
const reviewSchema = z.object({ bookingId: z.string().min(1), rating: z.number().int().min(1).max(5), text: z.string().max(1000).optional().nullable() });
export async function POST(request: NextRequest) { try { const user = await requireCurrentUser(); const input = reviewSchema.parse(await request.json()); const review = await createReview(input.bookingId, user.id, input.rating, input.text); return jsonOk({ review }, { status: 201 }); } catch (error) { return handleError(error); } }
