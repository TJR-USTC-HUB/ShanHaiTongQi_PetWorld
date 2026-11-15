import { z } from "zod";
import { jsonOk } from "@/app/api/_utils";
import { complaintPrioritySchema, complaintStatusSchema } from "@/lib/contracts/complaint";
import { requireAdmin } from "@/server/admin/auth";
import { listAdminComplaints } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

export async function GET(request: Request) {
  try {
    await requireAdmin(["SUPPORT", "SUPER"]);
    const query = new URL(request.url).searchParams;
    const status = complaintStatusSchema.optional().parse(query.get("status") ?? undefined);
    const priority = complaintPrioritySchema.optional().parse(query.get("priority") ?? undefined);
    const q = z.string().trim().max(100).optional().parse(query.get("q") ?? undefined);
    const page = z.coerce.number().int().min(1).max(10_000).parse(query.get("page") ?? 1);
    return jsonOk(await listAdminComplaints({ status, priority, q, page }));
  } catch (error) { return handleComplaintError(error); }
}
