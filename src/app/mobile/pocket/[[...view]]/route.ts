import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, {
      status: 307,
      headers: {
        location: loginHref(request.nextUrl.pathname + request.nextUrl.search),
        "cache-control": "private, no-store",
      },
    });
  }
  const modes = await prisma.petPocketTwin.findMany({
    where: { pet: { ownerId: user.id } },
    select: { petId: true, mode: true, keepsakeEnabledAt: true },
  });
  const boot = JSON.stringify(modes).replace(/</g, "\\u003c");
  const html = (await readFile(join(process.cwd(), "public", "mobile-v2", "pocket.html"), "utf8"))
    .replace(
      "</head>",
      `<script>window.POCKET_BASE="/mobile/pocket";</script><script id="pocket-pet-modes" type="application/json">${boot}</script></head>`,
    );
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store" },
  });
}
