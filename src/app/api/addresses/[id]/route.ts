import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { deleteServiceAddress, updateServiceAddress } from "@/server/addresses";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: Context) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    const address = await updateServiceAddress(user.id, id, await request.json());
    return jsonOk({ address }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}

export async function DELETE(_request: NextRequest, context: Context) {
  try {
    const user = await requireCurrentUser();
    const { id } = await context.params;
    return jsonOk(await deleteServiceAddress(user.id, id), { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
