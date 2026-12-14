import { NextRequest } from "next/server";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { saveProviderReport } from "@/server/admin/report-storage";

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const data = await request.formData();
    const file = data.get("file");
    if (!(file instanceof File)) return jsonError("INVALID_INPUT", "请上传申请材料文件", 400);
    const rawType = String(data.get("type") || "HEALTH_REPORT");
    const type = rawType === "EXPERIENCE_PROOF" || rawType === "OTHER" || rawType === "HEALTH_REPORT"
      ? rawType
      : null;
    if (!type) return jsonError("INVALID_INPUT", "材料类型无效", 400);
    const saved = await saveProviderReport({ applicantId: user.id, file, type });
    return jsonOk(saved, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
