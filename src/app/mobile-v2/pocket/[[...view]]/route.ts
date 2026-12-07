import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ view?: string[] }> },
) {
  const { view } = await context.params;
  const suffix = view?.length ? `/${view.map(encodeURIComponent).join("/")}` : "";
  const target = `/mobile/pocket${suffix}${request.nextUrl.search}`;
  return new NextResponse(null, {
    status: 307,
    headers: { location: target, "cache-control": "private, no-store" },
  });
}
