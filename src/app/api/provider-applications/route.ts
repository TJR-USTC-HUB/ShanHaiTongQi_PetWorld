import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createProviderApplication } from "@/server/providers";

const applicationSchema = z.object({ serviceTypes: z.array(z.string().min(1)).min(1), species: z.array(z.string().min(1)).min(1), districts: z.array(z.string().min(1)).min(1), priceText: z.string().trim().min(1).max(200), bio: z.string().trim().min(1).max(2000), linkedPublicPetIds: z.array(z.string()).default([]) });

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = applicationSchema.parse(await request.json());
    const application = await createProviderApplication({ ...input, applicantId: user.id });
    return jsonOk({ application: { id: application.id, status: application.status } }, { status: 201 });
  } catch (error) { return handleError(error); }
}
