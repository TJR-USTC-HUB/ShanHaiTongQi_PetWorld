import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { V5ApiError } from "@/lib/auth/guard";
import { requireAdmin } from "@/server/admin/auth";
import { getManagedRecordLinks, type ManagedRecordLinksOptions } from "@/server/admin/record-links";
export const dynamic = "force-dynamic";

const querySchema = z.object({
  linkedResource: z.string().trim().min(1).max(120).optional(),
  direction: z.enum(["incoming", "outgoing"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().refine((v) => v === 10 || v === 20 || v === 50 || v === 100, {
    message: "每页数量仅支持 10/20/50/100",
  }).optional(),
});

export async function GET(request: Request, context: { params: Promise<{resource:string;id:string}> }) {
  try {
    const admin = await requireAdmin();
    const { resource, id } = await context.params;
    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      linkedResource: url.searchParams.get("linkedResource") ?? undefined,
      direction: url.searchParams.get("direction") ?? undefined,
      page: url.searchParams.get("page") ?? undefined,
      pageSize: url.searchParams.get("pageSize") ?? undefined,
    });
    if (!parsed.success) {
      throw new V5ApiError("INVALID_QUERY", "分页参数不合法", 400);
    }
    const options: ManagedRecordLinksOptions = {
      linkedResource: parsed.data.linkedResource,
      direction: parsed.data.direction,
      page: parsed.data.page,
      pageSize: parsed.data.pageSize,
    };
    return jsonOk(await getManagedRecordLinks(admin, resource, id, options), {
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return handleError(error);
  }
}