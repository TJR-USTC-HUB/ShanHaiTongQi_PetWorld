import { jsonError } from "@/app/api/_utils";

// Legacy direct listing bypassed the new audited review workflow.
export async function PATCH() { return jsonError("NOT_FOUND", "请从宠托师审核流程处理上架状态", 404); }
