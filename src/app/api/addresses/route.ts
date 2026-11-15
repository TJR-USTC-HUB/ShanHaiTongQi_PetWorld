import { NextRequest } from "next/server";
import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { createServiceAddress, listServiceAddresses } from "@/server/addresses";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    return jsonOk({ addresses: await listServiceAddresses(user.id) }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const address = await createServiceAddress(user.id, await request.json());
    return jsonOk({ address }, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
