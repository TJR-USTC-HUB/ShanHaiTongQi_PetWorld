import { prisma as defaultPrisma } from "@/server/db";
import type { WechatEventEnvelope } from "@/lib/server/wechat-contracts";
import { applyIdentity, IntegrationError, PROJECT_ID } from "@/server/integration/identity-sync";

type Db = typeof defaultPrisma;

function versionOf(value: unknown) {
  try { const version = BigInt(String(value)); if (version < 0n) throw new Error(); return version; } catch { throw new IntegrationError("INVALID_VERSION", "身份版本无效", 400); }
}

/** Applies identity lifecycle events using the same mapping rules as login consumption. */
export async function applyIdentityEvent(envelope: WechatEventEnvelope, db: Db = defaultPrisma) {
  if (envelope.projectId !== PROJECT_ID) throw new IntegrationError("PROJECT_MISMATCH", "事件项目不匹配", 403);
  const version = versionOf(envelope.aggregateVersion);
  const subjectId = typeof envelope.data.subjectId === "string" ? envelope.data.subjectId : envelope.aggregateId;
  if (!subjectId) throw new IntegrationError("IDENTITY_DATA_INVALID", "身份事件缺少主体", 400);
  const current = await db.integrationSubject.findUnique({ where: { projectId_externalSubjectId: { projectId: PROJECT_ID, externalSubjectId: subjectId } }, select: { id: true, profileVersion: true } });
  if (current && version <= current.profileVersion) return "stale" as const;
  if (envelope.eventType === "identity.disabled") {
    if (!current) return "stale" as const;
    await db.integrationSubject.update({ where: { id: current.id }, data: { profileVersion: version, state: "DISABLED" } });
    return "applied" as const;
  }
  const phone = envelope.data.phone;
  const identity = envelope.data.wechatIdentity;
  if (!phone || typeof phone !== "object" || typeof (phone as Record<string, unknown>).countryCode !== "string" || typeof (phone as Record<string, unknown>).nationalNumber !== "string" || (phone as Record<string, unknown>).verified !== true) throw new IntegrationError("IDENTITY_DATA_INVALID", "身份事件缺少已验证手机号", 400);
  if (!identity || typeof identity !== "object" || typeof (identity as Record<string, unknown>).appId !== "string" || typeof (identity as Record<string, unknown>).openId !== "string") throw new IntegrationError("IDENTITY_DATA_INVALID", "身份事件缺少微信身份", 400);
  const result = await applyIdentity({
    authResultId: typeof envelope.data.authResultId === "string" ? envelope.data.authResultId : envelope.eventId,
    subjectId,
    profileVersion: version.toString(),
    phone: phone as { countryCode: string; nationalNumber: string; verified: true },
    wechatIdentity: identity as { appId: string; openId: string; unionId: string | null },
    verifiedAt: typeof envelope.data.verifiedAt === "string" ? envelope.data.verifiedAt : envelope.occurredAt,
    expiresAt: typeof envelope.data.expiresAt === "string" ? envelope.data.expiresAt : new Date(Date.now() + 5 * 60_000).toISOString(),
  });
  return result;
}
