import { jsonError } from "@/app/api/_utils";

// The old endpoint had no versioned checklist. All decisions now use the
// independent administrator session at /api/admin/reviews/[id]/decision.
export async function POST() { return jsonError("NOT_FOUND", "请从新的宠托师审核页面处理申请", 404); }
