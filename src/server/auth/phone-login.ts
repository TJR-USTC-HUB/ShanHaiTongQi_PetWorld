import type { User } from "@prisma/client";
import { prisma } from "@/server/db";
import { createSession } from "@/server/auth/session";
import { readState } from "@/server/admin/managed-state";

export type PhoneLoginResult =
  | { ok: true; user: Pick<User, "id" | "displayName" | "role"> }
  | { ok: false; code: "INVALID_INPUT" | "UNAUTHORIZED" | "FORBIDDEN"; message: string; status: number };

/** Normalizes full-width digits, spaces and +86 country code prefix. */
export function normalizePhone(raw: string | undefined): string {
  if (!raw) return "";
  const text = raw
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, " ")
    .normalize("NFKC")
    .replace(/[\s\u00a0-]/g, "");
  return /^\+?86(?=1[3-9]\d{9}$)/.test(text) ? text.replace(/^\+?86/, "") : text;
}

export function normalizeCode(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, " ")
    .normalize("NFKC")
    .replace(/\s/g, "");
}

const PHONE_RE = /^1[3-9]\d{9}$/;
const CODE_RE = /^\d{6}$/;

export async function loginWithPhone(rawPhone: string | undefined, rawCode: string | undefined): Promise<PhoneLoginResult> {
  const phone = normalizePhone(rawPhone);
  const code = normalizeCode(rawCode);
  if (!PHONE_RE.test(phone)) return { ok: false, code: "INVALID_INPUT", message: "请输入有效的 11 位手机号", status: 400 };
  if (!CODE_RE.test(code)) return { ok: false, code: "INVALID_INPUT", message: "请输入 6 位数字验证码", status: 400 };
  const expected = process.env.DEV_OTP_CODE ?? "246810";
  if (code !== expected) return { ok: false, code: "UNAUTHORIZED", message: "验证码不正确", status: 401 };

  const existing = await prisma.user.findUnique({ where: { phone } });
  let user: User;
  if (existing) {
    const state = await readState("users", existing.id);
    if (state.archivedAt) return { ok: false, code: "FORBIDDEN", message: "账号已归档，请联系客服", status: 403 };
    if (state.disabledAt) return { ok: false, code: "FORBIDDEN", message: "账号已被冻结，请联系客服", status: 403 };
    user = existing;
  } else {
    try {
      user = await prisma.user.create({ data: { phone, displayName: `用户${phone.slice(-4)}` } });
    } catch (error) {
      // Concurrent creation raced: fall back to the existing row, never create defaults again.
      if (typeof error === "object" && error && (error as { code?: string }).code === "P2002") {
        const again = await prisma.user.findUnique({ where: { phone } });
        if (!again) throw error;
        const state = await readState("users", again.id);
        if (state.archivedAt) return { ok: false, code: "FORBIDDEN", message: "账号已归档，请联系客服", status: 403 };
        if (state.disabledAt) return { ok: false, code: "FORBIDDEN", message: "账号已被冻结，请联系客服", status: 403 };
        user = again;
      } else {
        throw error;
      }
    }
  }

  // Guard the session insert boundary as well: never mint a session for a frozen user.
  const fresh = await readState("users", user.id);
  if (fresh.archivedAt || fresh.disabledAt) return { ok: false, code: "FORBIDDEN", message: "账号当前不可登录", status: 403 };

  await createSession(user.id);
  return { ok: true, user: { id: user.id, displayName: user.displayName, role: user.role } };
}
