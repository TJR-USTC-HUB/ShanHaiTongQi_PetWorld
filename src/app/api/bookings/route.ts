import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createBooking } from "@/server/service";
import { assertBookableProvider } from "@/server/providers";

const bookingSchema = z.object({ requestId: z.string().min(1).optional(), petId: z.string().min(1).optional(), providerId: z.string().min(1), authorizedScopes: z.array(z.enum(["pet_profile", "address", "door", "phone"])).default([]) });

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = bookingSchema.parse(await request.json());
    // Keep the F3 provider guard meaningful for old callers while F4 requires
    // the complete request and pet payload to create a real booking.
    if (!input.requestId || !input.petId) {
      await assertBookableProvider(input.providerId);
      return jsonError("CONFLICT", "创建预约需要服务需求和宠物", 409);
    }
    const booking = await createBooking({ requestId: input.requestId, petId: input.petId, providerId: input.providerId, authorizationScopes: input.authorizedScopes, ownerUserId: user.id });
    return jsonOk({ booking }, { status: 201 });
  } catch (error) { return handleError(error); }
}
