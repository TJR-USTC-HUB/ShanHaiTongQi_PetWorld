import { NextRequest } from "next/server";
import { handleError, jsonError, jsonOk } from "@/app/api/_utils";
import { requireCurrentUser } from "@/server/auth/session";
import { saveProviderReport } from "@/server/admin/report-storage";

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const data = await request.formData();
    const file = data.get("file");
    if (!(file instanceof File)) return jsonError("INVALID_INPUT", "请上传体检报告文件", 400);
    const saved = await saveProviderReport({ applicantId: user.id, file });
    return jsonOk(saved, { status: 201, headers: { "cache-control": "no-store" } });
  } catch (error) { return handleError(error); }
}
