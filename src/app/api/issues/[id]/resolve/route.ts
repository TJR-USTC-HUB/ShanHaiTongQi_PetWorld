import { jsonError } from "@/app/api/_utils";

// Human decisions now require the independent administrator session, a reason,
// an idempotency key and an audit entry through /api/admin/issues/[id]/resolve.
export async function POST() { return jsonError("NOT_FOUND", "请从人工后台处理工单", 404); }
