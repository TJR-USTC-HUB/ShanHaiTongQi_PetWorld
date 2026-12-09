import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ManagedStateError } from "@/server/admin/managed-state";
import { AuthError } from "@/server/auth/session";
import { ProviderError } from "@/server/providers";
import { ServiceError } from "@/server/service";
import { failure, success, type ErrorCode } from "@/lib/schemas";
import { IntegrationError } from "@/server/integration/identity-sync";
import { WechatGatewayError } from "@/lib/server/wechat-client";
import { PaymentSyncError } from "@/server/integration/payment-sync";
import { ConversationPersistenceError } from "@/server/conversation/prisma";
import { OrderError } from "@/server/orders/state-machine";
import { AdminAuthError } from "@/server/admin/auth";
import { AdminReviewError } from "@/server/admin/reviews";
import { ProviderReportError } from "@/server/admin/report-storage";
import { V5ApiError, v5JsonError } from "@/lib/auth/guard";

export function jsonOk<T>(data: T, init?: ResponseInit) { return NextResponse.json(success(data), init); }
export function jsonError(code: ErrorCode, message: string, status: number) { return NextResponse.json(failure(code, message), { status }); }
/** Integration endpoints expose their stable domain error code to clients. */
export function jsonIntegrationError(code: string, message: string, status: number, traceId = crypto.randomUUID()) {
  return NextResponse.json({ error: { code, message }, data: null, trace_id: traceId }, { status, headers: { "cache-control": "no-store" } });
}
export function handleError(error: unknown, traceId?: string) {
  if (error instanceof ManagedStateError) return jsonIntegrationError(error.code, error.message, 409, traceId);
  if (error instanceof V5ApiError) return v5JsonError(error, traceId ?? crypto.randomUUID());
  // request.json() can reject for an empty, truncated or malformed JSON body.
  // Never log or echo its message: runtimes may include raw request text.
  if (error instanceof SyntaxError && /\bJSON\b/i.test(error.message)) return jsonError("INVALID_INPUT", "请求内容不是有效的 JSON，请重新提交", 400);
  if (error instanceof ZodError) return jsonError("INVALID_INPUT", error.issues[0]?.message ?? "参数无效", 400);
  if (error instanceof AuthError) return jsonError(error.code, error.message, error.code === "UNAUTHORIZED" ? 401 : 403);
  if (error instanceof AdminAuthError) return jsonError(error.code === "RATE_LIMITED" ? "RATE_LIMITED" : error.code === "UNAUTHORIZED" || error.code === "INVALID_CREDENTIALS" || error.code === "LOCKED" ? "UNAUTHORIZED" : "FORBIDDEN", error.message, error.status);
  if (error instanceof AdminReviewError) return jsonError(error.code, error.message, error.status);
  if (error instanceof ProviderReportError) return jsonError(error.code, error.message, error.status);
  if (error instanceof ProviderError) return jsonError(error.code, error.message, error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 403);
  if (error instanceof ServiceError) return jsonError(error.code, error.message, error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_INPUT" ? 400 : error.code === "BOOKING_STATE_CONFLICT" ? 409 : error.code === "CONFLICT" ? 409 : 403);
  if (error instanceof IntegrationError) return jsonIntegrationError(error.code, error.message, error.status);
  if (error instanceof WechatGatewayError) return jsonIntegrationError(error.code, error.message, error.status);
  if (error instanceof PaymentSyncError) return jsonIntegrationError(error.code, error.message, error.status);
  if (error instanceof ConversationPersistenceError) return jsonError(error.code, error.message, error.code === "NOT_FOUND" ? 404 : error.code === "FORBIDDEN" ? 403 : error.code === "INVALID_INPUT" ? 400 : 409);
  if (error instanceof OrderError) return jsonError(error.code, error.message, error.status);
  if (error instanceof Error && error.message === "DEMO_MODE_REQUIRED") return jsonError("DEMO_MODE_REQUIRED", "演示身份切换未开启", 403);
  console.error(error);
  return jsonError("INTERNAL_ERROR", "服务暂时不可用", 500);
}
