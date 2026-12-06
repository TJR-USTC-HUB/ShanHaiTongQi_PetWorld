import { V5ApiError } from "@/lib/auth/guard";

const resources = ["contents", "followees", "favlists", "favlist_contents", "collections"] as const;
export type ZhihuUserResource = typeof resources[number];

export type ZhihuUserDataOptions = {
  limit?: number;
  offset?: number | string;
  favlistUrlToken?: number | string;
};

const objectFields = new Set(["Items", "Paging", "Favlists", "Author"]);
const scalarFields = new Set([
  "ContentType", "Url", "CreatedAt", "LikeCount", "CommentCount", "FavoriteCount", "Title", "Summary",
  "Fullname", "UrlToken", "AvatarUrl", "Headline", "Gender", "FollowerCount", "Description", "IsPublic",
  "FavTime", "Name", "IsEnd", "NextOffset", "Totals",
]);

type ZhihuData = Record<string, unknown>;

function asRecord(value: unknown): ZhihuData | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ZhihuData : undefined;
}

function limitData(data: ZhihuData, credentials: readonly string[], depth = 0): ZhihuData {
  const result: ZhihuData = {};
  for (const [key, value] of Object.entries(data)) {
    if (scalarFields.has(key)) {
      if (typeof value === "string") {
        if (!credentials.some((credential) => value.includes(credential) || value.includes(encodeURIComponent(credential)))) {
          result[key] = value.slice(0, 4096);
        }
      } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
        if (!credentials.includes(String(value))) result[key] = value;
      }
    } else if (depth < 3 && objectFields.has(key)) {
      if (Array.isArray(value)) {
        result[key] = value.slice(0, 50).flatMap((item: unknown) => {
          const record = asRecord(item);
          return record ? [limitData(record, credentials, depth + 1)] : [];
        });
      } else {
        const record = asRecord(value);
        if (record) result[key] = limitData(record, credentials, depth + 1);
      }
    }
  }
  return result;
}

function int64Param(value: string | number, minimum: bigint, field: string) {
  const text = String(value);
  if ((typeof value === "number" && !Number.isSafeInteger(value)) || !/^\d{1,19}$/.test(text)
    || BigInt(text) < minimum || BigInt(text) > 9_223_372_036_854_775_807n) {
    throw new V5ApiError("INVALID_ZHIHU_OPTIONS", `知乎请求参数 ${field} 无效`, 400);
  }
  return text;
}

export async function readZhihuUserData(
  accessToken: string,
  resource: ZhihuUserResource,
  options: ZhihuUserDataOptions = {},
  fetcher: typeof fetch = fetch,
): Promise<{ Data: ZhihuData; Code: 0 | 20000; Message: string }> {
  if (typeof accessToken !== "string" || !/^[\x21-\x7e]+$/.test(accessToken)) {
    throw new V5ApiError("ZHIHU_OAUTH_REQUIRED", "请先授权当前知乎账号", 401);
  }
  const accessSecret = process.env.ZHIHU_ACCESS_SECRET?.trim();
  if (!accessSecret || !/^[\x21-\x7e]+$/.test(accessSecret)) {
    throw new V5ApiError("ZHIHU_API_NOT_CONFIGURED", "尚未配置知乎开放平台调用凭证", 503);
  }
  if (!resources.includes(resource)) {
    throw new V5ApiError("INVALID_ZHIHU_RESOURCE", "不支持该知乎数据类型", 400);
  }

  const url = new URL(`https://developer.zhihu.com/api/v1/user/${resource}`);
  const limit = options.limit ?? 1;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new V5ApiError("INVALID_ZHIHU_OPTIONS", "知乎请求参数 Limit 必须是 1 到 50 的整数", 400);
  }
  url.searchParams.set("Limit", String(limit));
  if (resource === "contents") url.searchParams.set("ContentType", "all");
  if (resource === "favlist_contents") {
    if (options.favlistUrlToken === undefined) {
      throw new V5ApiError("INVALID_ZHIHU_OPTIONS", "读取收藏夹内容需要提供 FavlistUrlToken", 400);
    }
    url.searchParams.set("FavlistUrlToken", int64Param(options.favlistUrlToken, 1n, "FavlistUrlToken"));
  }
  if (options.offset !== undefined && (resource === "contents" || resource === "followees" || resource === "favlist_contents")) {
    url.searchParams.set("Offset", int64Param(options.offset, 0n, "Offset"));
  }

  try {
    const response = await fetcher(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessSecret}`,
        "X-OAuth-Token": accessToken,
        "X-Request-Timestamp": String(Math.floor(Date.now() / 1000)),
        "Content-Type": "application/json",
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("知乎接口请求失败");
    const body = asRecord(await response.json());
    const code = body?.Code;
    const data = asRecord(body?.Data);
    if ((code !== 0 && code !== 20000) || !data) throw new Error("知乎接口响应无效");
    return { Data: limitData(data, [accessToken, accessSecret]), Code: code, Message: "请求成功" };
  } catch {
    throw new V5ApiError("ZHIHU_API_REQUEST_FAILED", "暂时无法读取知乎数据，请稍后重试或重新授权", 502);
  }
}
