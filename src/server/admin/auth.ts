import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { AdminRole, AdminStatus, type AdminAccount } from "@prisma/client";
import { prisma } from "@/server/db";
import { recordAdminAction } from "./audit";

export const ADMIN_SESSION_COOKIE = "petworld_admin_session";
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const RATE_WINDOW_MS = 60 * 1000;
const MAX_ATTEMPTS_PER_WINDOW = 12;
const attempts = new Map<string, { count: number; until: number }>();

export type AdminIdentity = Pick<AdminAccount, "id" | "username" | "displayName" | "role" | "status">;
export class AdminAuthError extends Error {
  constructor(
    public readonly code: "UNAUTHORIZED" | "FORBIDDEN" | "LOCKED" | "INVALID_CREDENTIALS" | "RATE_LIMITED",
    message: string,
    public readonly status: number,
  ) { super(message); }
}

function hashToken(token: string) { return createHash("sha256").update(token).digest("hex"); }
function publicAdmin(row: AdminAccount): AdminIdentity {
  return { id: row.id, username: row.username, displayName: row.displayName, role: row.role, status: row.status };
}

export function hashAdminPassword(password: string) {
  if (password.length < 12) throw new Error("ADMIN_PASSWORD_TOO_SHORT");
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, Buffer.from(salt, "hex"), 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, saved: string) {
  const [scheme, salt, digest] = saved.split(":");
  if (scheme !== "scrypt" || !salt || !digest || !/^[0-9a-f]{32}$/.test(salt) || !/^[0-9a-f]{128}$/.test(digest)) return false;
  const actual = scryptSync(password, Buffer.from(salt, "hex"), 64);
  return timingSafeEqual(actual, Buffer.from(digest, "hex"));
}

function checkRate(username: string) {
  const now = Date.now();
  const key = username.toLowerCase();
  const old = attempts.get(key);
  const current = !old || old.until <= now ? { count: 1, until: now + RATE_WINDOW_MS } : { count: old.count + 1, until: old.until };
  attempts.set(key, current);
  if (attempts.size > 2000) {
    for (const [name, value] of attempts) if (value.until <= now) attempts.delete(name);
  }
  if (current.count > MAX_ATTEMPTS_PER_WINDOW) throw new AdminAuthError("RATE_LIMITED", "尝试过于频繁，请稍后再试", 429);
}

export async function authenticateAdmin(input: { username: string; password: string; ip?: string | null }) {
  const username = input.username.trim().toLowerCase();
  checkRate(username);
  const admin = await prisma.adminAccount.findUnique({ where: { username } });
  if (!admin || admin.status !== AdminStatus.ACTIVE) {
    await recordAdminAction({ adminId: admin?.id ?? null, action: "ADMIN_LOGIN_FAILED", targetType: "ADMIN_ACCOUNT", targetId: username, detail: { reason: "UNKNOWN_OR_DISABLED" }, ip: input.ip });
    throw new AdminAuthError("INVALID_CREDENTIALS", "用户名或密码错误", 401);
  }
  if (admin.lockedUntil && admin.lockedUntil.getTime() > Date.now()) {
    await recordAdminAction({ adminId: admin.id, action: "ADMIN_LOGIN_BLOCKED", targetType: "ADMIN_ACCOUNT", targetId: admin.id, detail: { reason: "LOCKED" }, ip: input.ip });
    throw new AdminAuthError("LOCKED", "登录暂时锁定，请稍后再试", 423);
  }
  if (!verifyPassword(input.password, admin.passwordHash)) {
    const updated = await prisma.adminAccount.update({ where: { id: admin.id }, data: { failedAttempts: { increment: 1 } } });
    if (updated.failedAttempts >= MAX_FAILURES) {
      await prisma.adminAccount.update({ where: { id: admin.id }, data: { lockedUntil: new Date(Date.now() + LOCK_MS) } });
    }
    await recordAdminAction({ adminId: admin.id, action: "ADMIN_LOGIN_FAILED", targetType: "ADMIN_ACCOUNT", targetId: admin.id, detail: { failedAttempts: updated.failedAttempts }, ip: input.ip });
    throw new AdminAuthError(updated.failedAttempts >= MAX_FAILURES ? "LOCKED" : "INVALID_CREDENTIALS", updated.failedAttempts >= MAX_FAILURES ? "登录暂时锁定，请稍后再试" : "用户名或密码错误", updated.failedAttempts >= MAX_FAILURES ? 423 : 401);
  }
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_MS);
  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.adminAccount.update({ where: { id: admin.id }, data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } });
    await tx.adminSession.create({ data: { adminId: admin.id, tokenHash: hashToken(token), expiresAt } });
    await recordAdminAction({ adminId: admin.id, action: "ADMIN_LOGIN", targetType: "ADMIN_ACCOUNT", targetId: admin.id, ip: input.ip }, tx);
    return updated;
  });
  attempts.delete(username);
  return { admin: publicAdmin(result), token, expiresAt };
}

export async function getCurrentAdmin(): Promise<AdminIdentity | null> {
  const token = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) return null;
  const row = await prisma.adminSession.findFirst({
    where: { tokenHash: hashToken(token), revokedAt: null, expiresAt: { gt: new Date() }, admin: { status: AdminStatus.ACTIVE } },
    include: { admin: true },
  });
  return row ? publicAdmin(row.admin) : null;
}

export async function requireAdmin(allowed?: AdminRole[]): Promise<AdminIdentity> {
  const admin = await getCurrentAdmin();
  if (!admin) throw new AdminAuthError("UNAUTHORIZED", "请先登录人工后台", 401);
  if (allowed && admin.role !== AdminRole.SUPER && !allowed.includes(admin.role)) throw new AdminAuthError("FORBIDDEN", "当前管理员无此权限", 403);
  return admin;
}

export async function revokeAdminSession() {
  const jar = await cookies();
  const token = jar.get(ADMIN_SESSION_COOKIE)?.value;
  if (token) {
    const session = await prisma.adminSession.findUnique({ where: { tokenHash: hashToken(token) } });
    if (session && !session.revokedAt) {
      await prisma.$transaction(async (tx) => {
        await tx.adminSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
        await recordAdminAction({ adminId: session.adminId, action: "ADMIN_LOGOUT", targetType: "ADMIN_ACCOUNT", targetId: session.adminId }, tx);
      });
    }
  }
  jar.delete(ADMIN_SESSION_COOKIE);
}

export { AdminRole };
