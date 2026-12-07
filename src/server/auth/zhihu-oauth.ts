import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Prisma } from "@prisma/client";
import { V5ApiError } from "@/lib/auth/guard";
import { prisma } from "@/server/db";
import { readZhihuUserData } from "@/server/auth/zhihu-api";

export const ZHIHU_STATE_COOKIE = "zhihu_oauth_state";
export const ZHIHU_STATE_COOKIE_PATH = "/api/auth/zhihu";

function parseHttpsUrl(value: string): URL | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return undefined;
  return url;
}

function isPublicRedirect(value: string) {
  const url = parseHttpsUrl(value);
  if (!url || url.search) return false;
  const hostname = url.hostname.replace(/\.$/, "");
  if (isIP(hostname.replace(/^\[|\]$/g, "")) || !hostname.includes(".")) return false;
  return !["localhost", "local", "localdomain", "internal", "lan", "home", "test", "invalid", "onion", "home.arpa"]
    .some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
}

function officialEndpoint(value: string, allowedHosts: readonly string[]): string {
  const url = parseHttpsUrl(value);
  return url && !url.port && !url.search && allowedHosts.includes(url.hostname) ? url.toString() : "";
}

export function getZhihuOAuthConfig() {
  const appUrl = process.env.APP_URL?.trim() || "";
  const appBase = parseHttpsUrl(appUrl);
  const redirectUri = process.env.ZHIHU_OAUTH_REDIRECT_URI?.trim()
    || (appBase && !appBase.search ? new URL("/api/auth/zhihu/callback", appBase).toString() : "");
  const authorizeUrl = process.env.ZHIHU_OAUTH_AUTHORIZE_URL?.trim() || "https://openapi.zhihu.com/authorize";
  const tokenUrl = process.env.ZHIHU_OAUTH_TOKEN_URL?.trim() || "https://openapi.zhihu.com/access_token";
  return {
    appId: process.env.ZHIHU_OAUTH_APP_ID?.trim() || "",
    appKey: process.env.ZHIHU_OAUTH_APP_KEY?.trim() || "",
    redirectUri: isPublicRedirect(redirectUri) ? redirectUri : "",
    authorizeUrl: officialEndpoint(authorizeUrl, ["openapi.zhihu.com"]),
    tokenUrl: officialEndpoint(tokenUrl, ["openapi.zhihu.com"]),
    userInfoUrl: officialEndpoint(process.env.ZHIHU_OAUTH_USERINFO_URL?.trim() || "", [
      "openapi.zhihu.com", "developer.zhihu.com", "api.zhihu.com", "www.zhihu.com",
    ]),
  };
}

function hasOAuthConfig(config: ReturnType<typeof getZhihuOAuthConfig>) {
  return Boolean(config.appId && config.appKey && config.redirectUri && config.authorizeUrl && config.tokenUrl);
}

export function isZhihuOAuthConfigured() {
  return hasOAuthConfig(getZhihuOAuthConfig());
}

export function zhihuNotConfiguredError() {
  return new V5ApiError(
    "OAUTH_NOT_CONFIGURED",
    "知乎 OAuth 尚未就绪，请配置应用凭证和已登记的公网 HTTPS 回调地址。开发环境的 HTTP 地址无法发起授权",
    503,
  );
}

export function buildZhihuAuthorizeUrl(state: string) {
  const config = getZhihuOAuthConfig();
  if (!hasOAuthConfig(config)) throw zhihuNotConfiguredError();

  const url = new URL(config.authorizeUrl);
  url.searchParams.set("app_id", config.appId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return url.toString();
}

type ZhihuProfile = { id: string; displayName?: string; avatarUrl?: string };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

async function readOAuthResponse(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) throw new Error("知乎接口请求失败");
  const body = asRecord(await response.json());
  if (!body) throw new Error("知乎接口响应格式无效");
  const code = body.Code ?? body.code;
  if (code !== undefined && code !== 0 && code !== 20000 && code !== "0" && code !== "20000") {
    throw new Error("知乎接口拒绝请求");
  }
  return body;
}

export async function exchangeZhihuCodeForToken(
  code: string,
  fetcher: typeof fetch = fetch,
): Promise<{ accessToken: string; expiresIn: number }> {
  const config = getZhihuOAuthConfig();
  if (!hasOAuthConfig(config)) throw zhihuNotConfiguredError();
  if (!code.trim()) throw new V5ApiError("INVALID_OAUTH_CODE", "缺少知乎授权码，请重新发起授权", 400);

  try {
    const body = await readOAuthResponse(await fetcher(config.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        app_id: config.appId,
        app_key: config.appKey,
        code,
        redirect_uri: config.redirectUri,
        grant_type: "authorization_code",
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }));
    const token = body.access_token === undefined ? asRecord(body.Data) ?? asRecord(body.data) : body;
    const accessToken = token?.access_token;
    const expiresIn = token?.expires_in;
    if (typeof accessToken !== "string" || !/^[\x21-\x7e]+$/.test(accessToken)
      || typeof expiresIn !== "number" || !Number.isSafeInteger(expiresIn) || expiresIn <= 0) {
      throw new Error("知乎令牌响应格式无效");
    }
    return { accessToken, expiresIn };
  } catch {
    throw new V5ApiError("OAUTH_EXCHANGE_FAILED", "知乎授权暂时不可用，请重新发起授权", 502);
  }
}

export async function exchangeZhihuCodeForProfile(code: string, fetcher: typeof fetch = fetch): Promise<ZhihuProfile> {
  const config = getZhihuOAuthConfig();
  if (!hasOAuthConfig(config)) throw zhihuNotConfiguredError();
  if (!config.userInfoUrl) {
    throw new V5ApiError("PROFILE_UNAVAILABLE", "尚未配置可验证知乎用户身份的资料接口", 503);
  }

  const { accessToken } = await exchangeZhihuCodeForToken(code, fetcher);
  try {
    const body = await readOAuthResponse(await fetcher(config.userInfoUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }));
    const profile = asRecord(body.Data) ?? asRecord(body.data) ?? body;
    const id = profile.id ?? profile.user_id;
    if ((typeof id !== "string" || !id.trim()) && !(typeof id === "number" && Number.isSafeInteger(id))) {
      throw new Error("知乎用户标识缺失");
    }

    const displayName = profile.name ?? profile.nickname;
    const avatarUrl = profile.avatar_url ?? profile.avatarUrl;
    return {
      id: String(id).trim(),
      displayName: typeof displayName === "string" ? displayName.trim() || undefined : undefined,
      avatarUrl: typeof avatarUrl === "string" && parseHttpsUrl(avatarUrl) ? avatarUrl : undefined,
    };
  } catch {
    throw new V5ApiError("PROFILE_UNAVAILABLE", "暂时无法验证知乎用户身份", 502);
  }
}

export async function bindOrCreateZhihuUser(profile: ZhihuProfile) {
  const provider = "ZHIHU";
  const providerUserId = profile.id;
  const where = { provider_providerUserId: { provider, providerUserId } } as const;
  const include = { user: true } as const;
  const existing = await prisma.oAuthIdentity.findUnique({ where, include });
  if (existing) {
    const nextName = profile.displayName || existing.displayName || "知乎用户";
    const nextAvatar = profile.avatarUrl || existing.avatarUrl || undefined;
    if (nextName !== existing.displayName || (nextAvatar && nextAvatar !== existing.avatarUrl)) {
      await prisma.oAuthIdentity.update({
        where,
        data: { displayName: nextName, avatarUrl: nextAvatar },
      });
    }
    const shouldUpdateUserName = Boolean(profile.displayName)
      && (existing.user.displayName === "知乎用户" || existing.user.displayName === existing.displayName);
    const shouldUpdateAvatar = Boolean(nextAvatar) && existing.user.avatarUrl !== nextAvatar;
    if (shouldUpdateUserName || shouldUpdateAvatar) {
      return prisma.user.update({
        where: { id: existing.user.id },
        data: {
          ...(shouldUpdateUserName ? { displayName: nextName } : {}),
          ...(shouldUpdateAvatar ? { avatarUrl: nextAvatar } : {}),
        },
      });
    }
    return existing.user;
  }

  const displayName = profile.displayName || "知乎用户";
  try {
    const identity = await prisma.oAuthIdentity.create({
      data: {
        provider,
        providerUserId,
        displayName,
        avatarUrl: profile.avatarUrl,
        user: { create: { displayName, avatarUrl: profile.avatarUrl } },
      },
      include,
    });
    return identity.user;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const concurrent = await prisma.oAuthIdentity.findUnique({ where, include });
      if (concurrent) return concurrent.user;
    }
    throw error;
  }
}

function extractZhihuProfileFromRecord(source: Record<string, unknown>): ZhihuProfile | null {
  const rawUrl = source.url ?? source.Url;
  let urlTokenFromUrl = "";
  if (typeof rawUrl === "string" && URL.canParse(rawUrl)) {
    const parsedUrl = new URL(rawUrl);
    if (parsedUrl.hostname === "www.zhihu.com" || parsedUrl.hostname.endsWith(".zhihu.com")) {
      const m = parsedUrl.pathname.match(/^\/(?:people|org)\/([^/]+)/);
      if (m?.[1]) urlTokenFromUrl = decodeURIComponent(m[1]).trim();
    }
  }
  const rawId = source.id ?? source.user_id ?? source.open_id ?? source.uid
    ?? source.url_token ?? source.UrlToken ?? (urlTokenFromUrl || undefined);
  const id = typeof rawId === "number" && Number.isSafeInteger(rawId)
    ? String(rawId)
    : typeof rawId === "string" ? rawId.trim() : "";
  // 严禁仅凭 displayName 哈希充当唯一标识，避免同名知乎用户登录到同一账号
  if (!id) return null;
  const rawName = source.name ?? source.Fullname ?? source.fullname ?? source.nickname;
  const displayName = typeof rawName === "string" && rawName.trim() ? rawName.trim().slice(0, 64) : undefined;
  const rawAvatar = source.avatar_url ?? source.AvatarUrl ?? source.avatarUrl;
  const avatarUrl = typeof rawAvatar === "string" && parseHttpsUrl(rawAvatar) ? rawAvatar : undefined;
  return { id, displayName, avatarUrl };
}

export async function fetchZhihuOfficialProfile(
  accessToken: string,
  fetcher: typeof fetch = fetch,
): Promise<ZhihuProfile | null> {
  const config = getZhihuOAuthConfig();
  const profileEndpoint = config.userInfoUrl || "https://openapi.zhihu.com/user";
  const accessSecret = process.env.ZHIHU_ACCESS_SECRET?.trim() || "";
  const headers: Record<string, string> = accessSecret
    ? {
        Authorization: `Bearer ${accessSecret}`,
        "X-OAuth-Token": accessToken,
        "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
        "Content-Type": "application/json",
      }
    : { Authorization: `Bearer ${accessToken}` };

  try {
    const res = await fetcher(profileEndpoint, {
      method: "GET",
      headers,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const body = asRecord(await res.json());
      const bizCode = body?.Code ?? body?.code;
      const bizOk = bizCode === undefined || bizCode === 0 || bizCode === 20000 || bizCode === "0" || bizCode === "20000";
      const source = bizOk ? (asRecord(body?.data) ?? asRecord(body?.Data) ?? asRecord(body?.user) ?? body) : undefined;
      if (source) {
        const parsed = extractZhihuProfileFromRecord(source);
        if (parsed) return parsed;
      }
    }
  } catch {
    // Fall through to official user contents author lookup
  }

  if (accessSecret) {
    try {
      const contents = await readZhihuUserData(accessToken, "contents", { limit: 1 }, fetcher);
      const items = Array.isArray(contents.Data?.Items) ? contents.Data.Items : [];
      const first = asRecord(items[0]);
      const author = asRecord(first?.Author);
      if (author) {
        const parsed = extractZhihuProfileFromRecord(author);
        if (parsed) return parsed;
      }
    } catch {
      // Fall through to deterministic token-scoped identity
    }
  }
  return null;
}

export async function resolveOrCreateZhihuLoginUser(accessToken: string, fetcher: typeof fetch = fetch) {
  const officialProfile = await fetchZhihuOfficialProfile(accessToken, fetcher);
  if (officialProfile) {
    return bindOrCreateZhihuUser(officialProfile);
  }
  const fallbackId = `zh_${createHash("sha256").update(accessToken).digest("hex").slice(0, 24)}`;
  return bindOrCreateZhihuUser({ id: fallbackId, displayName: "知乎用户" });
}
