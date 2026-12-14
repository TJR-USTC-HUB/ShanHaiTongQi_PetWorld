import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createProviderApplication, getLatestProviderApplication } from "@/server/providers";

const applicationSchema = z.object({
  serviceTypes: z.array(z.string().min(1)).min(1),
  species: z.array(z.string().min(1)).min(1),
  districts: z.array(z.string().min(1)).min(1),
  priceText: z.string().trim().min(1).max(200),
  bio: z.string().trim().min(1).max(2000),
  businessName: z.string().trim().min(1).max(80).optional(),
  linkedPublicPetIds: z.array(z.string()).default([]),
  originLatitude: z.number().min(-90).max(90).optional(),
  originLongitude: z.number().min(-180).max(180).optional(),
  serviceRadiusM: z.number().int().min(500).max(20000).optional(),
  tierPricing: z.array(z.object({
    maxDistanceM: z.number().int().min(1).max(20000),
    priceCents: z.number().int().min(0).max(1000000),
  })).min(1).max(8).optional(),
  healthReportMediaId: z.string().min(1).optional(),
  healthReportIssuedAt: z.string().datetime({ offset: true }).optional(),
  healthReportExpiresAt: z.string().datetime({ offset: true }).optional(),
  experienceDocumentIds: z.array(z.string().min(1)).max(8).optional(),
}).refine((value) => (value.originLatitude == null) === (value.originLongitude == null), { message: "出发点经纬度需要一起填写" })
  .refine((value) => !value.healthReportMediaId || Boolean(value.healthReportIssuedAt && value.healthReportExpiresAt), { message: "体检报告需要填写出具和到期日期" })
  .refine((value) => !value.healthReportIssuedAt || !value.healthReportExpiresAt || new Date(value.healthReportExpiresAt) > new Date(value.healthReportIssuedAt), { message: "体检报告到期时间必须晚于出具时间" });

export async function GET() {
  try {
    const user = await requireCurrentUser();
    return jsonOk({ application: await getLatestProviderApplication(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = applicationSchema.parse(await request.json());
    const application = await createProviderApplication({ ...input, applicantId: user.id });
    return jsonOk({ application: { id: application.id, status: application.status, version: application.version } }, { status: 201 });
  } catch (error) { return handleError(error); }
}
