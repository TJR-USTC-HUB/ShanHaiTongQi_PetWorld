export type AdminIdentity = { id: string; username: string; displayName: string; role: "REVIEWER" | "SUPPORT" | "SUPER"; status: string };

type ApiEnvelope<T> = { data?: T; error?: { message?: string } };

export async function adminRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, credentials: "same-origin", cache: "no-store" });
  const body = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (response.status === 401 && !url.endsWith("/auth/login") && typeof window !== "undefined") {
    window.location.assign(`/admin/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  }
  if (!response.ok) throw new Error(body.error?.message ?? `请求失败（${response.status}）`);
  if (!body.data) throw new Error("服务器没有返回结果，请重试");
  return body.data;
}

export function writeRequest(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json", "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify(body) };
}

export function displayDate(value: string | null | undefined) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString("zh-CN", { hour12: false });
}

export function shortId(value: string | null | undefined) { return value ? `…${value.slice(-8)}` : "—"; }
