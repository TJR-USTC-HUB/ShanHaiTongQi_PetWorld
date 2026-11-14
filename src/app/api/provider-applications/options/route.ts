import { handleError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { listApplicantPublicPets } from "@/server/providers";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    return jsonOk({ pets: await listApplicantPublicPets(user.id) });
  } catch (error) { return handleError(error); }
}
