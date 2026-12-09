import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { createRecord, listRecords, type PageSize } from "@/server/admin/data-manager";

export const dynamic = "force-dynamic";

const pageSizeSchema = z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]);

const listQuerySchema = z.object({
  search: z.string().max(200).optional(),
  sortKey: z.string().max(64).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().pipe(pageSizeSchema).default(20),
  filters: z.string().optional(),
}).strict();

const createSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  reason: z.string().max(1000).optional(),
  idempotencyKey: z.string().min(4).max(200),
}).strict();

export async function GET(request: Request, context: { params: Promise<{ resource: string }> }) {
  try {
    await requireAdmin(["SUPER"]);
    const { resource } = await context.params;
    const url = new URL(request.url);
    const raw = Object.fromEntries(url.searchParams.entries());
    let filters: Record<string, string> | undefined;
    if (raw.filters) {
      try {
        const parsed = JSON.parse(String(raw.filters)) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          filters = parsed as Record<string, string>;
        }
      } catch { filters = undefined; }
      delete raw.filters;
    }
    const parsed = listQuerySchema.parse(raw);
    const data = await listRecords(resource, {
      search: parsed.search,
      sortKey: parsed.sortKey,
      sortDir: parsed.sortDir,
      page: parsed.page,
      pageSize: parsed.pageSize as PageSize,
      filters,
    });
    return jsonOk(data, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ resource: string }> }) {
  try {
    const admin = await requireAdmin(["SUPER"]);
    const { resource } = await context.params;
    const body = createSchema.parse(await request.json());
    const result = await createRecord({ id: admin.id, role: "SUPER" }, resource, body);
    return jsonOk(result);
  } catch (error) {
    return handleError(error);
  }
}
