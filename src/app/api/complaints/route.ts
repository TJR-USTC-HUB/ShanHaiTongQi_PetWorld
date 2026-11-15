import { z } from "zod";
import { handleComplaintError } from "@/server/complaints-http";
import { jsonOk } from "@/app/api/_utils";
import { createComplaintSchema } from "@/lib/contracts/complaint";
import { requireCurrentUser } from "@/server/auth/session";
import { createComplaint, listPartyComplaints } from "@/server/complaints";

export async function GET(request: Request) {
  try {
    const actor = await requireCurrentUser();
    const orderId = z.string().min(1).optional().parse(new URL(request.url).searchParams.get("orderId") ?? undefined);
    return jsonOk({ complaints: await listPartyComplaints(actor, orderId) });
  } catch (error) { return handleComplaintError(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await requireCurrentUser();
    const input = createComplaintSchema.parse(await request.json());
    return jsonOk({ complaint: await createComplaint(actor, input) }, { status: 201 });
  } catch (error) { return handleComplaintError(error); }
}
