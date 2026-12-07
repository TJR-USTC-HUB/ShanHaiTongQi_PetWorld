import { NextRequest, NextResponse } from "next/server";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";
import { buildMobileSectionUrl, sectionFromLegacyView } from "@/server/mobile/render-shell";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const section = sectionFromLegacyView(request.nextUrl.searchParams.get("view"));
  const target = buildMobileSectionUrl(section, request.nextUrl.searchParams);
  const user = await getCurrentUser();
  if (!user) {
    return new NextResponse(null, {
      status: 307,
      headers: {
        location: loginHref(target),
        "cache-control": "private, no-store",
      },
    });
  }
  return new NextResponse(null, {
    status: 307,
    headers: {
      location: target,
      "cache-control": "private, no-store",
    },
  });
}
