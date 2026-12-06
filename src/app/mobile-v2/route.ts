import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";

export async function GET(request: NextRequest) {
  if (!await getCurrentUser()) return new NextResponse(null, { status: 307, headers: {
    location: loginHref(`/mobile-v2${request.nextUrl.search}`), "cache-control": "private, no-store",
  } });
  const shell = await readFile(join(process.cwd(), "public", "pet-world.html"), "utf8");
  const html = shell
    .replace('<script src="https://cdn.tailwindcss.com"></script>', '<link rel="stylesheet" href="/mobile-v2/shell.css">')
    .replace(/<link[^>]+href="https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>/g, "")
    .replace("</head>", '<link rel="stylesheet" href="/mobile-v2/archive-bridge.css"><script>window.PetWorldEntry="/mobile-v2";</script></head>')
    .replace("</body>", '<script src="/mobile-v2/archive-bridge.js" defer></script></body>');
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" } });
}
