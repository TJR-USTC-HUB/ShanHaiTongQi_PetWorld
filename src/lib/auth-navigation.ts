/** A login may only return to a normal page on this application. */
export function safeLoginReturn(value: string | null | undefined, fallback = "/onboarding"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return fallback;
  let decoded = value;
  try {
    // Reject encoded slashes, backslashes and controls as well as their nested
    // encodings before handing a location to the browser.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch { return fallback; }
  if (decoded.startsWith("//") || /[\\\u0000-\u0020\u007f]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) return fallback;
  try {
    const url = new URL(value, "http://petworld.local");
    const decodedUrl = new URL(decoded, "http://petworld.local");
    if (url.origin !== "http://petworld.local" || decodedUrl.origin !== "http://petworld.local" || /^\/(?:login|api)(?:\/|$)/i.test(decodedUrl.pathname)) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return fallback; }
}

export function loginHref(returnTo: string): string {
  return `/login?next=${encodeURIComponent(safeLoginReturn(returnTo, "/assistant"))}`;
}
