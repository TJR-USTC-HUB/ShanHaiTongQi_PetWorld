import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/server/db";
import { getWechatGatewayClient, WechatGatewayError } from "@/lib/server/wechat-client";
import { decryptIntegrationSecret, encryptIntegrationSecret, encryptPhone, normalizePhone, phoneLookupHmac } from "@/lib/server/phone-crypto";
import type { VerifiedIdentityResult } from "@/lib/server/wechat-contracts";

export const PROJECT_ID = process.env.WECHAT_PROJECT_ID ?? "opc_lane_care";
export const CHANNEL_ID = process.env.WECHAT_CHANNEL_ID ?? "miniapp_bridge";
export const AUTH_BINDING_COOKIE = "wechat_auth_binding";
export const AUTH_VERIFIER_COOKIE = "wechat_pkce_verifier";

export class IntegrationError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409, public readonly retryable = false) { super(message); }
}

function sha256(value: string | Buffer) { return createHash("sha256").update(value).digest(); }
function base64Url(value: Buffer) { return value.toString("base64url"); }
function challenge(verifier: string) { return base64Url(sha256(verifier)); }
function id() { return crypto.randomUUID(); }

export function generateAuthSecrets() {
  const browserBinding = base64Url(randomBytes(32));
  const verifier = base64Url(randomBytes(32));
  return { browserBinding, verifier, codeChallenge: challenge(verifier) };
}

export function authCookieOptions(expiresAt: Date) {
  // Secure cookies are required in production, but browsers silently drop them
  // on the local HTTP dev server. Keep the binding/verifier cookies usable for
  // the fake gateway and local integration flow while retaining HTTPS-only
  // transport in deployed environments.
  return { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https://"), expires: expiresAt, path: "/" };
}

export async function createAuthIntent(input?: { returnRouteKey?: string }) {
  const secrets = generateAuthSecrets();
  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const gateway = getWechatGatewayClient();
  const gatewayIntent = await gateway.createAuthIntent({ channelId: CHANNEL_ID, codeChallenge: secrets.codeChallenge, codeChallengeMethod: "S256", returnRouteKey: input?.returnRouteKey ?? "login_complete" }, id());
  const row = await prisma.authIntent.create({ data: { id: id(), projectId: PROJECT_ID, gatewayIntentId: gatewayIntent.id, browserBindingHash: sha256(secrets.browserBinding), pkceVerifierCiphertext: encryptIntegrationSecret(secrets.verifier), encryptionKeyVersion: "PHONE_ENC_KEY:v1", status: gatewayIntent.status, expiresAt } });
  return { row, gatewayIntent, ...secrets };
}

async function loadIntent(intentId: string, browserBinding: string) {
  const row = await prisma.authIntent.findUnique({ where: { id: intentId } });
  if (!row || row.projectId !== PROJECT_ID) throw new IntegrationError("NOT_FOUND", "授权意图不存在", 404);
  const expected = row.browserBindingHash;
  const actual = sha256(browserBinding);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw new IntegrationError("FORBIDDEN", "授权意图不属于当前浏览器", 403);
  if (row.expiresAt <= new Date() && row.status !== "COMPLETED") {
    await prisma.authIntent.update({ where: { id: row.id }, data: { status: "EXPIRED" } });
    throw new IntegrationError("AUTH_INTENT_EXPIRED", "授权意图已过期", 410);
  }
  return row;
}

export async function getAuthIntentForBrowser(intentId: string, browserBinding: string) {
  const row = await loadIntent(intentId, browserBinding);
  const gateway = getWechatGatewayClient();
  try {
    const remote = await gateway.getAuthIntent(row.gatewayIntentId);
    if (remote.status !== row.status && row.status !== "COMPLETED") await prisma.authIntent.update({ where: { id: row.id }, data: { status: remote.status } });
    return { id: row.id, status: remote.status, launchUrl: remote.launchUrl, expiresAt: remote.expiresAt, channelId: remote.channelId, returnRouteKey: remote.returnRouteKey };
  } catch (error) {
    if (error instanceof WechatGatewayError) throw new IntegrationError(error.code, error.message, error.status, error.retryable);
    throw error;
  }
}

export async function applyIdentity(result: VerifiedIdentityResult) {
  if (!result.phone.verified) throw new IntegrationError("PHONE_NOT_VERIFIED", "微信未返回已验证手机号", 409);
  const normalized = normalizePhone(result.phone.countryCode, result.phone.nationalNumber);
  const lookup = phoneLookupHmac(normalized);
  const encrypted = encryptPhone(normalized);
  try {
    return await prisma.$transaction(async (tx) => {
      const existingSubject = await tx.integrationSubject.findUnique({ where: { projectId_externalSubjectId: { projectId: PROJECT_ID, externalSubjectId: result.subjectId } } });
      const phoneSubject = await tx.integrationSubject.findFirst({ where: { projectId: PROJECT_ID, phoneLookupHmac: lookup } });
      if (phoneSubject && existingSubject && phoneSubject.localUserId !== existingSubject.localUserId) throw new IntegrationError("ACCOUNT_LINK_REQUIRED", "该手机号已绑定其他账号，请先完成账号绑定", 409);
      if (phoneSubject && (!existingSubject || phoneSubject.localUserId !== existingSubject.localUserId)) throw new IntegrationError("ACCOUNT_LINK_REQUIRED", "该手机号已绑定其他账号，请先完成账号绑定", 409);
      let subject = existingSubject;
      let localUserId = subject?.localUserId;
      if (!localUserId) {
        const legacyUser = await tx.user.findUnique({ where: { phone: normalized } });
        if (legacyUser) throw new IntegrationError("ACCOUNT_LINK_REQUIRED", "该手机号已存在本地账号，请先完成账号绑定", 409);
        const user = await tx.user.create({ data: { displayName: `微信用户${normalized.slice(-4)}` } });
        localUserId = user.id;
        subject = await tx.integrationSubject.create({ data: { id: id(), projectId: PROJECT_ID, externalSubjectId: result.subjectId, localUserId, phoneCountryCode: result.phone.countryCode, phoneCiphertext: encrypted, phoneLookupHmac: lookup, phoneKeyVersion: "PHONE_ENC_KEY:v1", phoneVerifiedAt: new Date(result.verifiedAt), profileVersion: BigInt(result.profileVersion), state: "ACTIVE" } });
      } else {
        subject = await tx.integrationSubject.update({ where: { id: subject!.id }, data: { phoneCountryCode: result.phone.countryCode, phoneCiphertext: encrypted, phoneLookupHmac: lookup, phoneKeyVersion: "PHONE_ENC_KEY:v1", phoneVerifiedAt: new Date(result.verifiedAt), profileVersion: BigInt(result.profileVersion), state: "ACTIVE" } });
      }
      const existingAccount = await tx.wechatAccount.findUnique({ where: { projectId_appId_openId: { projectId: PROJECT_ID, appId: result.wechatIdentity.appId, openId: result.wechatIdentity.openId } } });
      if (existingAccount && existingAccount.subjectRowId !== subject.id) throw new IntegrationError("ACCOUNT_LINK_REQUIRED", "微信身份已绑定其他账号，请先完成账号绑定", 409);
      if (!existingAccount) await tx.wechatAccount.create({ data: { id: id(), projectId: PROJECT_ID, subjectRowId: subject.id, sourceIdentityId: result.authResultId, appId: result.wechatIdentity.appId, openId: result.wechatIdentity.openId, unionId: result.wechatIdentity.unionId } });
      return { localUserId, subjectId: subject.id };
    });
  } catch (error) {
    if (error instanceof IntegrationError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const account = await prisma.wechatAccount.findUnique({ where: { projectId_appId_openId: { projectId: PROJECT_ID, appId: result.wechatIdentity.appId, openId: result.wechatIdentity.openId } } });
      const subject = await prisma.integrationSubject.findUnique({ where: { projectId_externalSubjectId: { projectId: PROJECT_ID, externalSubjectId: result.subjectId } } });
      if (account && (!subject || account.subjectRowId !== subject.id)) throw new IntegrationError("ACCOUNT_LINK_REQUIRED", "微信身份已绑定其他账号，请先完成账号绑定", 409);
      if (subject) return { localUserId: subject.localUserId, subjectId: subject.id };
    }
    throw error;
  }
}

export async function consumeAuthIntent(input: { intentId: string; browserBinding: string; verifier: string; idempotencyKey: string }) {
  const row = await loadIntent(input.intentId, input.browserBinding);
  let storedVerifier: string;
  try { storedVerifier = decryptIntegrationSecret(row.pkceVerifierCiphertext); } catch { throw new IntegrationError("INTERNAL_ERROR", "授权校验数据不可用", 500); }
  if (storedVerifier !== input.verifier) throw new IntegrationError("VERIFIER_INVALID", "授权校验失败", 401);
  if (row.status === "COMPLETED" && row.completedLocalUserId) return { localUserId: row.completedLocalUserId, authResultId: row.authResultId };
  const gateway = getWechatGatewayClient();
  let result: VerifiedIdentityResult;
  try { result = await gateway.consumeAuthIntent(row.gatewayIntentId, input.verifier, input.idempotencyKey); } catch (error) {
    if (error instanceof WechatGatewayError) throw new IntegrationError(error.code, error.message, error.status, error.retryable);
    throw error;
  }
  const applied = await applyIdentity(result);
  const resultHash = sha256(JSON.stringify(result));
  await prisma.authIntent.update({ where: { id: row.id }, data: { authResultId: result.authResultId, resultPayloadHash: resultHash, completedLocalUserId: applied.localUserId, status: "COMPLETED", completedAt: new Date() } });
  return { localUserId: applied.localUserId, authResultId: result.authResultId, subjectId: result.subjectId };
}
