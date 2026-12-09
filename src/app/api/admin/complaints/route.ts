import { z } from "zod";
import { jsonOk } from "@/app/api/_utils";
import { complaintPrioritySchema, complaintStatusSchema } from "@/lib/contracts/complaint";
import { adminListFields, dateRangeError, isOrderedDateRange } from "@/server/admin/list-query";
import { requireAdmin } from "@/server/admin/auth";
import { listAdminComplaints } from "@/server/complaints";
import { handleComplaintError } from "@/server/complaints-http";

const querySchema = z.object({
  ...adminListFields,
  q: z.string().trim().max(100).optional(),
  status: complaintStatusSchema.optional(),
  priority: complaintPrioritySchema.optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "priority", "status"]).optional(),
}).refine(isOrderedDateRange, dateRangeError);

export async function GET(request: Request) {
  try {
    await requireAdmin(["SUPPORT", "SUPER"]);
    const query = querySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    return jsonOk(await listAdminComplaints(query));
  } catch (error) { return handleComplaintError(error); }
}
