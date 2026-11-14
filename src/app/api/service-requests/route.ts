import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createServiceRequest } from "@/server/service";

const requestSchema = z.object({ petId: z.string().min(1), type: z.enum(["home_feeding", "boarding"]), district: z.string().trim().min(1).max(80), startAt: z.string().datetime(), endAt: z.string().datetime().optional().nullable(), budgetCny: z.union([z.number().nonnegative(), z.string().regex(/^\d+(\.\d{1,2})?$/)]).optional(), note: z.string().max(2000).optional() });
export async function POST(request: NextRequest) { try { const user = await requireCurrentUser(); const input = requestSchema.parse(await request.json()); const created = await createServiceRequest({ ...input, ownerUserId: user.id }); return jsonOk({ request: created }, { status: 201 }); } catch (error) { return handleError(error); } }
