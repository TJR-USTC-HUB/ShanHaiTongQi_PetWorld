import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { requireCurrentUser } from "@/server/auth/session";
import { jsonOk, handleError } from "@/app/api/_utils";
import { prisma } from "@/server/db";

const modeSchema = z.enum(["owner", "sitter"]);
const COOKIE = "petworld_view_mode";

export async function GET() {
  try {
    const user = await requireCurrentUser();
    const value = (await cookies()).get(COOKIE)?.value;
    if (value === "sitter") {
      // A submitted application is enough to keep the sitter workspace open.
      // Only approved profiles are allowed to appear in the market or accept
      // orders; the task page explains the pending review state.
      const provider = await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: { id: true, status: true } });
      return jsonOk({ mode: provider ? "sitter" : "owner", registrationRequired: !provider });
    }
    return jsonOk({ mode: "owner", registrationRequired: false });
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = modeSchema.parse((await request.json()).mode);
    if (input === "sitter") {
      const provider = await prisma.providerProfile.findFirst({ where: { userId: user.id }, select: { id: true, status: true } });
      if (!provider) return jsonOk({ mode: "owner", registrationRequired: true, redirectTo: "/service/become-provider" });
    }
    const response = jsonOk({ mode: input });
    response.cookies.set(COOKIE, input, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 7 });
    return response;
  } catch (error) { return handleError(error); }
}
