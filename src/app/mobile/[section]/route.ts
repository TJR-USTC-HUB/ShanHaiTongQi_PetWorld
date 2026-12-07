import { NextRequest, NextResponse } from "next/server";
import { isMobileSection, renderMobileShell } from "@/server/mobile/render-shell";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ section: string }> },
) {
  const { section } = await context.params;
  if (!isMobileSection(section)) {
    return new NextResponse(null, {
      status: 307,
      headers: { location: "/mobile/home", "cache-control": "private, no-store" },
    });
  }
  return renderMobileShell(request, section);
}
