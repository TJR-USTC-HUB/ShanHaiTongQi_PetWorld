import { handleError, jsonError } from "@/app/api/_utils";
import { ComplaintError } from "@/server/complaints";

export function handleComplaintError(error: unknown) {
  return error instanceof ComplaintError ? jsonError(error.code, error.message, error.status) : handleError(error);
}
