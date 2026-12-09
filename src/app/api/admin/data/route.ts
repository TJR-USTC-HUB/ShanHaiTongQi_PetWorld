import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { MANAGED_RESOURCES, resourceMetadata } from "@/server/admin/data-catalog";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireAdmin(["SUPER"]);
    const resources = MANAGED_RESOURCES.map(resourceMetadata);
    return jsonOk({ resources }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}

// zod schema is imported here so route-level validation stays co-located with the resource list contract.
void z;
