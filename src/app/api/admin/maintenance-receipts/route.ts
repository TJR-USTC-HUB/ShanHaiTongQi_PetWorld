import { z } from "zod";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/server/admin/auth";
import { handleError, jsonOk } from "@/app/api/_utils";
import { listMaintenanceReceipts } from "@/server/admin/maintenance-receipts";

export const dynamic = "force-dynamic";

const querySchema = z
  .object({
    resource: z.string().trim().min(1).max(80).optional(),
    datasetId: z.string().trim().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  })
  .strict();

/**
 * GET /api/admin/maintenance-receipts
 *
 * Returns only the opaque receipt identifiers required to resume a restore
 * flow. Request-scoped so no CDN/proxy caching leaks another admin's state.
 */
export async function GET(request: Request) {
  try {
    const admin = await requireAdmin();
    const url = new URL(request.url);
    const raw: Record<string, string> = {};
    for (const key of ["resource", "datasetId", "limit"] as const) {
      const value = url.searchParams.get(key);
      if (value !== null && value !== "") raw[key] = value;
    }
    const parsed = querySchema.parse(raw);
    const data = await listMaintenanceReceipts(
      { id: admin.id, role: admin.role },
      {
        resource: parsed.resource,
        datasetId: parsed.datasetId,
        limit: parsed.limit,
      },
    );
    const response = jsonOk({ receipts: data.receipts });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (error) {
    const response = handleError(error);
    if (response instanceof NextResponse) response.headers.set("Cache-Control", "no-store");
    return response;
  }
}
