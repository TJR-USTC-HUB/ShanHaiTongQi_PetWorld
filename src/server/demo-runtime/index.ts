/**
 * Removable demo-pass gate. See ./README.md for deletion steps.
 * Business modules must not read DEMO_MODE directly — call helpers here.
 */
import { prisma } from "@/server/db";
import { recordAdminAction } from "@/server/admin/audit";
import type { DemoRuntimeView } from "@/lib/contracts/demo-runtime";

export type { DemoRuntimeView } from "@/lib/contracts/demo-runtime";
export const DEMO_PASS_SETTING_KEY = "demo_pass_enabled";

type Cache = { enabled: boolean; envAllowed: boolean; at: number };
let cache: Cache | null = null;
const CACHE_MS = 2_000;

/** Env master gate: without this, the runtime toggle cannot enable demo-pass. */
export function demoRuntimeEnvAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.DEMO_MODE?.trim() === "true" || env.DEMO_RUNTIME_ALLOWED?.trim() === "true";
}

function readLegacyDefault(env: Record<string, string | undefined> = process.env): boolean {
  // Preserve prior roadshow behavior until an explicit runtime row exists.
  return env.DEMO_MODE?.trim() === "true";
}

function invalidateDemoRuntimeCache() {
  cache = null;
}

async function loadRuntimeEnabled(): Promise<{ enabled: boolean; envAllowed: boolean; source: "env_blocked" | "db" | "legacy_default" }> {
  const envAllowed = demoRuntimeEnvAllowed();
  if (!envAllowed) return { enabled: false, envAllowed: false, source: "env_blocked" };

  const row = await prisma.adminRuntimeSetting.findUnique({ where: { key: DEMO_PASS_SETTING_KEY } });
  if (!row) return { enabled: readLegacyDefault(), envAllowed: true, source: "legacy_default" };

  const enabled = row.value === true || (typeof row.value === "object" && row.value !== null && (row.value as { enabled?: unknown }).enabled === true);
  return { enabled, envAllowed: true, source: "db" };
}

/** Whether demo-pass capabilities are currently on (env + runtime). */
export async function isDemoPassEnabled(): Promise<boolean> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache.enabled && cache.envAllowed;

  const loaded = await loadRuntimeEnabled();
  cache = { enabled: loaded.enabled, envAllowed: loaded.envAllowed, at: now };
  return loaded.enabled && loaded.envAllowed;
}

/**
 * Sync peek for hot paths (upload/location). Prefer async isDemoPassEnabled when possible.
 * Uses short-lived cache; cold start falls back to DEMO_MODE only.
 */
export function isDemoPassEnabledSync(env: Record<string, string | undefined> = process.env): boolean {
  if (!demoRuntimeEnvAllowed(env)) return false;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.enabled;
  return env.DEMO_MODE?.trim() === "true";
}

/** SUPER + demo-pass on — replaces scattered DEMO_MODE && SUPER checks for admin overrides. */
export async function isDemoPassForAdmin(adminId: string): Promise<boolean> {
  if (!(await isDemoPassEnabled())) return false;
  return Boolean(
    await prisma.adminAccount.findFirst({
      where: { id: adminId, role: "SUPER", status: "ACTIVE" },
      select: { id: true },
    }),
  );
}

export async function getDemoRuntimeView(admin: { id: string; role: string } | null): Promise<DemoRuntimeView> {
  const loaded = await loadRuntimeEnabled();
  cache = { enabled: loaded.enabled, envAllowed: loaded.envAllowed, at: Date.now() };
  const row = loaded.source === "db"
    ? await prisma.adminRuntimeSetting.findUnique({ where: { key: DEMO_PASS_SETTING_KEY } })
    : null;
  return {
    envAllowed: loaded.envAllowed,
    enabled: loaded.enabled && loaded.envAllowed,
    runtimeEnabled: row ? (row.value === true || (typeof row.value === "object" && row.value !== null && (row.value as { enabled?: unknown }).enabled === true)) : null,
    source: loaded.source,
    canToggle: Boolean(admin && admin.role === "SUPER" && loaded.envAllowed),
  };
}

export async function setDemoPassEnabled(input: {
  enabled: boolean;
  adminId: string;
  idempotencyKey: string;
}): Promise<DemoRuntimeView> {
  if (!demoRuntimeEnvAllowed()) {
    throw new DemoRuntimeError("DEMO_MODE_REQUIRED", "环境未允许演示放行（需 DEMO_MODE 或 DEMO_RUNTIME_ALLOWED）", 403);
  }
  const admin = await prisma.adminAccount.findFirst({
    where: { id: input.adminId, role: "SUPER", status: "ACTIVE" },
    select: { id: true, role: true },
  });
  if (!admin) throw new DemoRuntimeError("FORBIDDEN", "仅超级管理员可切换演示放行", 403);

  const before = await loadRuntimeEnabled();
  await prisma.adminRuntimeSetting.upsert({
    where: { key: DEMO_PASS_SETTING_KEY },
    create: { key: DEMO_PASS_SETTING_KEY, value: input.enabled, updatedBy: input.adminId },
    update: { value: input.enabled, updatedBy: input.adminId },
  });
  invalidateDemoRuntimeCache();
  if (before.enabled !== input.enabled) {
    await recordAdminAction({
      adminId: input.adminId,
      action: "DEMO_PASS_TOGGLE",
      targetType: "AdminRuntimeSetting",
      targetId: DEMO_PASS_SETTING_KEY,
      detail: {
        idempotencyKey: input.idempotencyKey,
        from: before.enabled,
        to: input.enabled,
        sourceBefore: before.source,
      },
    });
  }
  return getDemoRuntimeView(admin);
}

export class DemoRuntimeError extends Error {
  constructor(
    readonly code: "DEMO_MODE_REQUIRED" | "FORBIDDEN" | "INVALID_INPUT",
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "DemoRuntimeError";
  }
}

/** @deprecated Prefer importing from demo-runtime; kept as sync alias for fulfillment. */
export function demoUploadEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return isDemoPassEnabledSync(env);
}
