import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const findFirst = vi.fn();
const upsert = vi.fn();
const create = vi.fn();

vi.mock("@/server/db", () => ({
  prisma: {
    adminRuntimeSetting: { findUnique, upsert },
    adminAccount: { findFirst },
    adminActionLog: { create },
  },
}));

vi.mock("@/server/admin/audit", () => ({
  recordAdminAction: (...args: unknown[]) => create(...args),
}));

describe("demo-runtime gate", () => {
  beforeEach(() => {
    vi.resetModules();
    findUnique.mockReset();
    findFirst.mockReset();
    upsert.mockReset();
    create.mockReset();
    delete process.env.DEMO_MODE;
    delete process.env.DEMO_RUNTIME_ALLOWED;
  });

  it("blocks when env master gate is off", async () => {
    const { isDemoPassEnabled, demoRuntimeEnvAllowed, isDemoPassEnabledSync } = await import("../index");
    expect(demoRuntimeEnvAllowed()).toBe(false);
    expect(isDemoPassEnabledSync()).toBe(false);
    expect(await isDemoPassEnabled()).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("uses legacy DEMO_MODE default when no DB row", async () => {
    process.env.DEMO_MODE = "true";
    findUnique.mockResolvedValue(null);
    const { isDemoPassEnabled } = await import("../index");
    expect(await isDemoPassEnabled()).toBe(true);
  });

  it("respects persisted runtime off even if DEMO_MODE is on", async () => {
    process.env.DEMO_MODE = "true";
    findUnique.mockResolvedValue({ key: "demo_pass_enabled", value: false });
    const { isDemoPassEnabled, isDemoPassForAdmin } = await import("../index");
    expect(await isDemoPassEnabled()).toBe(false);
    expect(await isDemoPassForAdmin("admin-1")).toBe(false);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it("requires SUPER when enabling admin override", async () => {
    process.env.DEMO_MODE = "true";
    findUnique.mockResolvedValue({ key: "demo_pass_enabled", value: true });
    findFirst.mockResolvedValue({ id: "admin-1" });
    const { isDemoPassForAdmin } = await import("../index");
    expect(await isDemoPassForAdmin("admin-1")).toBe(true);
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: "admin-1", role: "SUPER", status: "ACTIVE" }),
    }));
  });

  it("setDemoPassEnabled upserts and audits", async () => {
    process.env.DEMO_RUNTIME_ALLOWED = "true";
    findFirst.mockResolvedValue({ id: "admin-1", role: "SUPER" });
    findUnique
      .mockResolvedValueOnce(null) // load before
      .mockResolvedValueOnce({ key: "demo_pass_enabled", value: true }); // view after
    upsert.mockResolvedValue({ key: "demo_pass_enabled", value: true });
    create.mockResolvedValue({});
    const { setDemoPassEnabled } = await import("../index");
    const view = await setDemoPassEnabled({ enabled: true, adminId: "admin-1", idempotencyKey: "idem-demo-1" });
    expect(upsert).toHaveBeenCalled();
    expect(create).toHaveBeenCalled();
    expect(view.enabled).toBe(true);
    expect(view.canToggle).toBe(true);
  });
});
