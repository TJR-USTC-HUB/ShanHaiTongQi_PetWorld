import { cookies } from "next/headers";
import { createHash, randomBytes } from "node:crypto";
import type { User } from "@prisma/client";
import { prisma } from "@/server/db";
import { readState } from "@/server/admin/managed-state";

export const SESSION_COOKIE = "petworld_session";
const SESSION_DAYS = 7;
function hashToken(token: string) { return createHash("sha256").update(token).digest("hex"); }

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.session.create({ data: { userId, tokenHash: hashToken(token), expiresAt } });
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https://"), expires: expiresAt, path: "/" });
  return { token, expiresAt };
}

export async function destroySession() {
  const jar = await cookies(); const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await prisma.session.updateMany({ where: { tokenHash: hashToken(token), revokedAt: null }, data: { revokedAt: new Date() } });
  jar.delete(SESSION_COOKIE);
}

/**
 * Resolves the logged-in user. A valid session does not imply an active user:
 * managed state on `users` may have archived or disabled the account, and in
 * that case we deliberately return null so callers treat it as logged out.
 * Admin sessions use their own table and are intentionally not affected here.
 */
export async function getCurrentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value; if (!token) return null;
  const session = await prisma.session.findFirst({ where: { tokenHash: hashToken(token), revokedAt: null, expiresAt: { gt: new Date() } }, include: { user: true } });
  if (!session?.user) return null;
  const state = await readState("users", session.user.id);
  if (state.archivedAt || state.disabledAt) return null;
  return session.user;
}

export async function requireCurrentUser() { const user = await getCurrentUser(); if (!user) throw new AuthError("UNAUTHORIZED", "请先登录或账户已被禁用"); return user; }

export class AuthError extends Error { constructor(public readonly code: "UNAUTHORIZED" | "FORBIDDEN", message: string) { super(message); } }
