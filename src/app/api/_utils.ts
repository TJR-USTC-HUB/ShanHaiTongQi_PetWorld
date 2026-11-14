import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { AuthError } from "@/server/auth/session";
import { ProviderError } from "@/server/providers";
import { ServiceError } from "@/server/service";
import { failure, success, type ErrorCode } from "@/lib/schemas";

export function jsonOk<T>(data: T, init?: ResponseInit) { return NextResponse.json(success(data), init); }
export function jsonError(code: ErrorCode, message: string, status: number) { return NextResponse.json(failure(code, message), { status }); }
export function handleError(error: unknown) {
  if (error instanceof ZodError) return jsonError("INVALID_INPUT", error.issues[0]?.message ?? "参数无效", 400);
  if (error instanceof AuthError) return jsonError(error.code, error.message, error.code === "UNAUTHORIZED" ? 401 : 403);
  if (error instanceof ProviderError) return jsonError(error.code, error.message, error.code === "NOT_FOUND" ? 404 : error.code === "CONFLICT" ? 409 : 403);
  if (error instanceof ServiceError) return jsonError(error.code, error.message, error.code === "NOT_FOUND" ? 404 : error.code === "INVALID_INPUT" ? 400 : error.code === "BOOKING_STATE_CONFLICT" ? 409 : error.code === "CONFLICT" ? 409 : 403);
  if (error instanceof Error && error.message === "DEMO_MODE_REQUIRED") return jsonError("DEMO_MODE_REQUIRED", "演示身份切换未开启", 403);
  console.error(error);
  return jsonError("INTERNAL_ERROR", "服务暂时不可用", 500);
}
