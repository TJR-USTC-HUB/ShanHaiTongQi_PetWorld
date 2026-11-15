import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { revealAdminOrderContact } from "@/server/admin/order-read";

/** A deliberate click reveals contact details and writes an administrator audit record. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["SUPPORT", "SUPER"]);
    const { id } = await context.params;
    const contact = await revealAdminOrderContact(id, admin.id);
    return contact ? jsonOk({ contact }, { headers: { "cache-control": "private, no-store" } }) : jsonError("NOT_FOUND", "订单不存在", 404);
  } catch (error) { return handleError(error); }
}
