import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { getProviderDetails } from "@/server/providers";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const provider = await getProviderDetails(id);
    if (!provider) return jsonError("NOT_FOUND", "服务方不存在或暂未上架", 404);
    return jsonOk({ provider });
  } catch (error) { return handleError(error); }
}
