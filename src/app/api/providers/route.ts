import { NextRequest } from "next/server";
import { z } from "zod";
import { jsonOk, handleError } from "@/app/api/_utils";
import { listListedProviders } from "@/server/providers";

const querySchema = z.object({ serviceType: z.string().optional(), district: z.string().optional(), species: z.string().optional(), type: z.enum(["individual", "business"]).optional() });

export async function GET(request: NextRequest) {
  try {
    const query = Object.fromEntries(request.nextUrl.searchParams.entries());
    const filters = querySchema.parse(query);
    return jsonOk({ providers: await listListedProviders(filters) });
  } catch (error) { return handleError(error); }
}
