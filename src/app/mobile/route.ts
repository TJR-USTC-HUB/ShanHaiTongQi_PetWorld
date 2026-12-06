import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";

export async function GET(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, {
      status: 307,
      headers: {
        Location: loginHref(`/mobile${request.nextUrl.search}`),
        "Cache-Control": "private, no-store",
      },
    });
  }

  const html = await readFile(join(process.cwd(), "public", "pet-world.html"), "utf8");
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
    },
  });
}
