import { createHash, randomBytes } from "node:crypto";
import { V5ApiError } from "@/lib/auth/guard";

export const ZHIHU_CONNECTION_COOKIE = "zhihu_connection";
type Pending = { userId: string; sessionHash: string; expiresAt: number };
type Grant = Pending & { accessToken: string };
type Memory = { pending: Map<string, Pending>; grants: Map<string, Grant> };
const globalMemory = globalThis as typeof globalThis & { zhihuSessionMemory?: Memory };
const memory = globalMemory.zhihuSessionMemory ??= { pending: new Map(), grants: new Map() };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function prune() {
  for (const map of [memory.pending, memory.grants]) {
    for (const [key, value] of map) if (value.expiresAt <= Date.now()) map.delete(key);
  }
}
function capacity(map: Map<string, Pending>) {
  prune();
  if (map.size >= 2000) throw new V5ApiError("ZHIHU_BUSY", "授权请求较多，请稍后重试", 503);
}
export function rememberZhihuRequest(state: string, userId: string, session: string) {
  if (!userId || !session) throw new V5ApiError("INVALID_OAUTH_SESSION", "请先登录后连接知乎", 401);
  capacity(memory.pending);
  memory.pending.set(hash(state), { userId, sessionHash: hash(session), expiresAt: Date.now() + 600_000 });
}
export function hasZhihuRequest(state: string) { prune(); return memory.pending.has(hash(state)); }
export function consumeZhihuRequest(state: string, userId: string, session: string) {
  prune();
  const key = hash(state), pending = memory.pending.get(key);
  if (!pending || pending.userId !== userId || pending.sessionHash !== hash(session)) {
    throw new V5ApiError("INVALID_OAUTH_SESSION", "登录会话已变化，请重新连接知乎", 400);
  }
  memory.pending.delete(key);
}
export function saveZhihuGrant(userId: string, session: string, token: { accessToken: string; expiresIn: number }) {
  if (!userId || !session) throw new V5ApiError("INVALID_OAUTH_SESSION", "请先登录后连接知乎", 401);
  capacity(memory.grants);
  if (!token.accessToken || !Number.isSafeInteger(token.expiresIn) || token.expiresIn <= 0) {
    throw new V5ApiError("INVALID_OAUTH_TOKEN", "授权响应无效，请重新连接", 502);
  }
  const key = randomBytes(32).toString("hex");
  const expiresAt = Date.now() + Math.min(token.expiresIn, 7 * 86400) * 1000;
  for (const [id, grant] of memory.grants) if (grant.userId === userId && grant.sessionHash === hash(session)) memory.grants.delete(id);
  memory.grants.set(hash(key), { userId, sessionHash: hash(session), accessToken: token.accessToken, expiresAt });
  return { key, expiresAt };
}
export function findZhihuGrant(key: string, userId: string, session: string) {
  if (!userId || !session || !key) return undefined;
  prune();
  const grant = key ? memory.grants.get(hash(key)) : undefined;
  return grant?.userId === userId && grant.sessionHash === hash(session) ? grant : undefined;
}
export function removeZhihuGrant(key: string, userId: string, session: string) {
  if (!findZhihuGrant(key, userId, session)) return;
  for (const [id, grant] of memory.grants) if (grant.userId === userId && grant.sessionHash === hash(session)) memory.grants.delete(id);
}
