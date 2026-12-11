import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { normalizeCode, normalizePhone, loginWithPhone } from "@/server/auth/phone-login";

// next/headers cookies mock must persist tokens written by createSession and
// replay them on get, otherwise the real session jar breaks.
const jar = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => name === "petworld_session" && jar.token
      ? { name, value: jar.token } : undefined,
    set: (name: string, value: string) => {
      if (name === "petworld_session") jar.token = value;
    },
    delete: (name: string) => {
      if (name === "petworld_session") jar.token = undefined;
    },
  }),
}));
vi.unmock("@/server/db");
vi.unmock("@/server/auth/session");

const prefix = `phone-${randomUUID()}`;
const tracked = new Set<string>();
// Random unique 199-prefixed phone for the seeded fixture to avoid polluting a
// shared test database.
const seeded = `${prefix}-seed`;
const seededPhone = "199" + String(Math.floor(Math.random() * 1_000_000_000)).padStart(9, "0");
let seededAdminId: string | undefined;
const newPhone = "19988" + String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
let prisma: typeof import("@/server/db").prisma;
let createSession: typeof import("@/server/auth/session").createSession;
let ready = false;

function track(id: string) { tracked.add(id); return id; }

async function cleanup() {
  if (!ready) return;
  const userIds = Array.from(tracked);
  if (userIds.length > 0) {
    await prisma.managedRecordState.deleteMany({
      where: { resource: "users", recordId: { in: userIds } },
    });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  if (seededAdminId) {
    await prisma.adminAccount.deleteMany({ where: { id: seededAdminId } });
    seededAdminId = undefined;
  }
}

describe("phone login (unit)", () => {
  it("normalizes full-width, +86 prefix only when the rest is 11 digits", () => {
    expect(normalizePhone(" 138 0000 0001 ")).toBe("13800000001");
    expect(normalizePhone("＋８６１３８０００００００１")).toBe("13800000001");
    expect(normalizePhone("+86 138-0000-0001")).toBe("13800000001");
    expect(normalizePhone("8613800000001")).toBe("13800000001");
    expect(normalizePhone("1380000000")).toBe("1380000000");
    expect(normalizePhone("")).toBe("");
    expect(/^1[3-9]\d{9}$/.test(normalizePhone("12345"))).toBe(false);
  });
  it("normalizes codes", () => {
    expect(normalizeCode("２４６８１０")).toBe("246810");
    expect(normalizeCode(" 246 810 ")).toBe("246810");
  });
});

describe("loginWithPhone (real PostgreSQL)", () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? "file:///missing-test-database");
    if (process.env.VITEST !== "true" || !["postgresql:", "postgres:"].includes(url.protocol)
      || !["localhost", "127.0.0.1"].includes(url.hostname)) {
      throw new Error("Phone login integration tests require a local PostgreSQL DATABASE_URL and VITEST=true");
    }
    ({ prisma } = await import("@/server/db"));
    ({ createSession } = await import("@/server/auth/session"));
    await prisma.$connect();
    ready = true;
    vi.stubEnv("DEV_OTP_CODE", "246810");
    // 断言 createSession 被调用（真实实现会持久化）。
    // ManagedRecordState.changedByAdminId is required: provision a unique
    // SUPER admin fixture used only by this test and cleaned up afterwards.
    const admin = await prisma.adminAccount.create({
      data: {
        username: `${prefix}-super`,
        passwordHash: "test-hash-not-used",
        displayName: "phone-login-super",
        role: "SUPER",
        status: "ACTIVE",
      },
    });
    seededAdminId = admin.id;
    const seededUser = await prisma.user.create({ data: { id: seeded, phone: seededPhone, displayName: seeded } });
    track(seededUser.id);
  });

  afterAll(async () => {
    try { await cleanup(); } finally {
      if (ready) { await prisma.$disconnect(); }
      vi.unstubAllEnvs();
    }
  });

  it("creates a user for a new phone and mints one session", async () => {
    const result = await loginWithPhone(newPhone, "２４６８１０");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    track(result.user.id);
    const user = await prisma.user.findUniqueOrThrow({ where: { phone: newPhone } });
    expect(user.id).toBe(result.user.id);
    const sessions = await prisma.session.findMany({ where: { userId: user.id } });
    expect(sessions).toHaveLength(1);
  });

  it("reuses an existing account on re-login", async () => {
    const first = await loginWithPhone(newPhone, "246810");
    const second = await loginWithPhone(newPhone, "246810");
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.user.id).toBe(first.user.id);
    const users = await prisma.user.count({ where: { phone: newPhone } });
    expect(users).toBe(1);
  });

  it("rejects a wrong code without creating a user", async () => {
    const badPhone = "19977" + String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
    const result = await loginWithPhone(badPhone, "000000");
    expect(result).toMatchObject({ ok: false, code: "UNAUTHORIZED", status: 401 });
    expect(await prisma.user.count({ where: { phone: badPhone } })).toBe(0);
  });

  it("refuses to mint a session for an archived or disabled user", async () => {
    const archivedPhone = "19966" + String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
    const created = await prisma.user.create({ data: { phone: archivedPhone, displayName: "归档" } });
    track(created.id);
    if (!seededAdminId) throw new Error("SUPER admin fixture missing");
    // Real write: managedRecordState.upsert on (resource, recordId). No fake writeState.
    await prisma.managedRecordState.upsert({
      where: { resource_recordId: { resource: "users", recordId: created.id } },
      create: {
        resource: "users",
        recordId: created.id,
        reason: "phone-login test archive",
        revision: 1,
        changedByAdminId: seededAdminId,
        archivedAt: new Date(),
      },
      update: {
        reason: "phone-login test archive",
        revision: 1,
        changedByAdminId: seededAdminId,
        archivedAt: new Date(),
        disabledAt: null,
      },
    });
    const before = await prisma.session.count({ where: { userId: created.id } });
    const archived = await loginWithPhone(archivedPhone, "246810");
    expect(archived).toMatchObject({ ok: false, code: "FORBIDDEN", status: 403 });
    expect(await prisma.session.count({ where: { userId: created.id } })).toBe(before);
    await prisma.managedRecordState.upsert({
      where: { resource_recordId: { resource: "users", recordId: created.id } },
      create: {
        resource: "users",
        recordId: created.id,
        reason: "phone-login test disable",
        revision: 1,
        changedByAdminId: seededAdminId,
        archivedAt: null,
        disabledAt: new Date(),
      },
      update: {
        reason: "phone-login test disable",
        revision: 1,
        changedByAdminId: seededAdminId,
        archivedAt: null,
        disabledAt: new Date(),
      },
    });
    const disabled = await loginWithPhone(archivedPhone, "246810");
    expect(disabled).toMatchObject({ ok: false, code: "FORBIDDEN", status: 403 });
    expect(await prisma.session.count({ where: { userId: created.id } })).toBe(before);
  });

  it("keeps a single row under concurrent same-phone logins", async () => {
    const racePhone = "19955" + String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0");
    const results = await Promise.allSettled([
      loginWithPhone(racePhone, "246810"),
      loginWithPhone(racePhone, "246810"),
      loginWithPhone(racePhone, "246810"),
    ]);
    const userIds = new Set<string>();
    for (const r of results) {
      expect(r.status).toBe("fulfilled");
      if (r.status !== "fulfilled") continue;
      expect(r.value.ok).toBe(true);
      if (r.value.ok) userIds.add(r.value.user.id);
    }
    expect(userIds.size).toBe(1);
    const userId = Array.from(userIds)[0];
    track(userId);
    expect(await prisma.user.count({ where: { phone: racePhone } })).toBe(1);
    expect(await prisma.session.count({ where: { userId } })).toBe(3);
  });
});
