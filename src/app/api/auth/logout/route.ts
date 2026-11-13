import { jsonOk, handleError } from "@/app/api/_utils";
import { destroySession } from "@/server/auth/session";
export async function POST() { try { await destroySession(); return jsonOk({ loggedOut: true }); } catch (error) { return handleError(error); } }
