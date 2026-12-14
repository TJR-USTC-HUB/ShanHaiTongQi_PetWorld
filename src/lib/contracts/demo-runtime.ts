/** Shared view shape for admin demo-pass toggle (safe for client imports). */
export type DemoRuntimeView = {
  envAllowed: boolean;
  enabled: boolean;
  runtimeEnabled: boolean | null;
  source: "env_blocked" | "db" | "legacy_default";
  canToggle: boolean;
};
