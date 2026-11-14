import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { requireCurrentUser } from "@/server/auth/session";
import { jsonOk, jsonError, handleError } from "@/app/api/_utils";
import { prisma } from "@/server/db";

const modeSchema = z.enum(["owner", "sitter"]);
const COOKIE = "petworld_view_mode";

export async function GET() {
  try {
    await requireCurrentUser();
    const value = (await cookies()).get(COOKIE)?.value;
    if (value === "sitter") {
      const user = await requireCurrentUser();
      const provider = await prisma.providerProfile.findFirst({ where: { userId: user.id, status: "approved", isListed: true }, select: { id: true } });
      return jsonOk({ mode: provider ? "sitter" : "owner" });
    }
    return jsonOk({ mode: "owner" });
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireCurrentUser();
    const input = modeSchema.parse((await request.json()).mode);
    if (input === "sitter") {
      const provider = await prisma.providerProfile.findFirst({ where: { userId: user.id, status: "approved", isListed: true }, select: { id: true } });
      if (!provider) return jsonError("FORBIDDEN", "当前账号尚未通过资料人工审核", 403);
    }
    const response = jsonOk({ mode: input });
    response.cookies.set(COOKIE, input, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 7 });
    return response;
  } catch (error) { return handleError(error); }
}
