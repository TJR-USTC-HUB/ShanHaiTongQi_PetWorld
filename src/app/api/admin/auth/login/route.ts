import { NextRequest } from "next/server";
import { z } from "zod";
import { handleError, jsonOk } from "@/app/api/_utils";
import { ADMIN_SESSION_COOKIE, authenticateAdmin } from "@/server/admin/auth";

const schema = z.object({ username: z.string().trim().min(1).max(80), password: z.string().min(1).max(256) });

export async function POST(request: NextRequest) {
  try {
    const input = schema.parse(await request.json());
    const { admin, token, expiresAt } = await authenticateAdmin({ ...input, ip: request.headers.get("x-real-ip") });
    const response = jsonOk({ admin }, { headers: { "cache-control": "no-store" } });
    response.cookies.set(ADMIN_SESSION_COOKIE, token, {
      httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" || (process.env.APP_URL ?? "").startsWith("https://"), expires: expiresAt, path: "/",
    });
    return response;
  } catch (error) { return handleError(error); }
}
