import { randomUUID } from "node:crypto";
import { v5JsonOk } from "@/lib/auth/guard";
import { isZhihuOAuthConfigured } from "@/server/auth/zhihu-oauth";

export async function GET() {
  const configured = isZhihuOAuthConfigured();
  return v5JsonOk({
    enabled: configured,
    loginEnabled: configured,
    redirectUriConfigured: Boolean(process.env.ZHIHU_OAUTH_REDIRECT_URI?.trim()),
  }, randomUUID());
}
