/**
 * @deprecated Thin adapter — prefer `@/server/demo-runtime`.
 * Kept so existing imports keep working until demo-runtime is removed.
 */
import { isDemoPassForAdmin, isDemoPassEnabled, demoRuntimeEnvAllowed } from "@/server/demo-runtime";

/** Roadshow overrides require env master gate + runtime demo-pass + active SUPER. */
export async function isDemoSuper(adminId: string) {
  return isDemoPassForAdmin(adminId);
}

export { isDemoPassEnabled, demoRuntimeEnvAllowed };
