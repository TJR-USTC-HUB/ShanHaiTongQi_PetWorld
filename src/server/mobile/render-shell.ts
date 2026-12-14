import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { loginHref } from "@/lib/auth-navigation";
import { getCurrentUser } from "@/server/auth/session";

export type MobileSection = "home" | "service" | "publish" | "archive" | "me" | "sitter";

const sectionToInitial: Record<MobileSection, { view: string; role: "owner" | "sitter" }> = {
  home: { view: "home", role: "owner" },
  service: { view: "progress", role: "owner" },
  publish: { view: "publish", role: "owner" },
  archive: { view: "archive", role: "owner" },
  me: { view: "profile", role: "owner" },
  sitter: { view: "tasks", role: "sitter" },
};

const legacyViewToSection: Record<string, MobileSection> = {
  home: "home",
  progress: "service",
  service: "service",
  orders: "service",
  report: "service",
  agreement: "publish",
  publish: "publish",
  archive: "archive",
  pets: "archive",
  profile: "me",
  me: "me",
  sitter: "sitter",
  tasks: "sitter",
};

export function sectionFromLegacyView(view?: string | null): MobileSection {
  if (!view) return "home";
  const key = view.toLowerCase();
  return Object.hasOwn(legacyViewToSection, key) ? legacyViewToSection[key] : "home";
}

export function isMobileSection(value: string): value is MobileSection {
  return Object.hasOwn(sectionToInitial, value);
}

export function buildMobileSectionUrl(section: MobileSection, searchParams: URLSearchParams): string {
  const next = new URLSearchParams(searchParams);
  next.delete("view");
  const qs = next.toString();
  return qs ? `/mobile/${section}?${qs}` : `/mobile/${section}`;
}

export async function renderMobileShell(request: NextRequest, section: MobileSection) {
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

  const initial = sectionToInitial[section];
  const boot = JSON.stringify({ section, view: initial.view, role: initial.role }).replace(/</g, "\\u003c");
  const shell = await readFile(join(process.cwd(), "public", "pet-world.html"), "utf8");
  const html = shell
    .replace('<script src="https://cdn.tailwindcss.com"></script>', '<link rel="stylesheet" href="/mobile-v2/shell.css">')
    .replace(
      "</head>",
      `<link rel="stylesheet" href="/mobile-v2/archive-bridge.css?v=20261213j"><link rel="stylesheet" href="/mobile-v2/approved-adjustments.css?v=20261213j"><link rel="stylesheet" href="/mobile-v2/order-aftersales.css?v=20261213j"><link rel="stylesheet" href="/mobile-v2/service-cards.css?v=20261213j"><link rel="stylesheet" href="/mobile-v2/companion-home.css?v=20261213-home-restored"><script>window.PetWorldEntry="/mobile";window.__MOBILE_ROUTE_CONFIG__=${boot};</script></head>`,
    )
    .replace("</body>", '<script src="/mobile-v2/archive-bridge.js?v=20261213-home-restored" defer></script><script src="/mobile-v2/floating-controls.js?v=20261213-home-restored" defer></script><script src="/mobile-v2/order-aftersales.js?v=20261213j" defer></script></body>');

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
    },
  });
}
