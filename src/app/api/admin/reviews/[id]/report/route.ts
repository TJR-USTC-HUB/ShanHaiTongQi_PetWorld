import { NextResponse } from "next/server";
import { handleError } from "@/app/api/_utils";
import { requireAdmin } from "@/server/admin/auth";
import { recordAdminAction } from "@/server/admin/audit";
import { readProviderReport } from "@/server/admin/report-storage";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireAdmin(["REVIEWER", "SUPER"]);
    const applicationId = (await context.params).id;
    const { document, file } = await readProviderReport(applicationId);
    await recordAdminAction({
      adminId: admin.id, action: "VIEW_PROVIDER_REPORT",
      targetType: "PROVIDER_DOCUMENT", targetId: document.id,
      detail: { applicationId },
    });
    return new NextResponse(new Uint8Array(file), { headers: {
      "content-type": document.mimeType, "content-disposition": "inline",
      "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    } });
  } catch (error) { return handleError(error); }
}
