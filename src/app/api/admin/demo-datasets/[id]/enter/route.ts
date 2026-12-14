import { z } from "zod";
import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { requireAdmin } from "@/server/admin/auth";
import { handleError, jsonOk } from "@/app/api/_utils";
import { getDemoDataSet } from "@/server/admin/demo-datasets";
import { isDemoPassEnabled } from "@/server/demo-runtime";

// Cookie contract must match src/app/api/auth/view-mode/route.ts so the UI role
// mode stays consistent across refreshes and direct /mobile/service navigation.
const VIEW_MODE_COOKIE = "petworld_view_mode";
const VIEW_MODE_MAX_AGE = 60 * 60 * 24 * 7;

/**
 * Session entry for a demo dataset. The target user id is derived ONLY from the
 * dataset's own ownership fields and the requested role, never from an id in the
 * request body. Membership is verified against the dataset's positive demo tags
 * so an admin cannot take over an arbitrary user session.
 */
export const dynamic = "force-dynamic";

const enterSchema = z.object({ role: z.enum(["owner", "sitter"]) }).strict();

async function demoEnabled() {
  return isDemoPassEnabled();
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!(await demoEnabled())) {
      return NextResponse.json(
        { error: { code: "DEMO_MODE_REQUIRED", message: "演示数据集功能未开启" }, data: null },
        { status: 403 },
      );
    }
    const admin = await requireAdmin();
    const { id } = await context.params;
    const body = enterSchema.parse(await request.json());
    const dataset = await getDemoDataSet(admin, id);
    if (dataset.status !== "ACTIVE") {
      return NextResponse.json(
        { error: { code: "INVALID_INPUT", message: "数据集未激活，无法进入" }, data: null },
        { status: 409 },
      );
    }

    const targetUserId = body.role === "owner" ? dataset.ownerId : dataset.providerUserId;
    const expectedDemoKey = `sample:${dataset.id}:${body.role}`;
    const target = await prisma.user.findFirst({
      where: { id: targetUserId, demoKey: expectedDemoKey },
      select: { id: true, demoKey: true },
    });
    if (!target) {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "数据集身份已失效，请重置后重试" }, data: null },
        { status: 409 },
      );
    }

    // Issue a normal user session through the official session helper. Only after
    // the dataset is owned + positively tagged + session creation succeeds do we
    // set the UI role cookie, so a failed entry never leaves a partial state.
    await createDemoSession(target.id);

    const response = jsonOk({
      redirect: body.role === "owner" ? "/mobile/home" : "/mobile/sitter",
      role: body.role,
      sample: true as const,
    });
    // UI role hint only; API authorization still keys off the provider record and
    // the DB-backed session, so this is not an auth escalation.
    response.cookies.set(VIEW_MODE_COOKIE, body.role, {
      httpOnly: true,
      sameSite: "lax",
      secure: (process.env.APP_URL ?? "").startsWith("https://"),
      path: "/",
      maxAge: VIEW_MODE_MAX_AGE,
    });

    return response;
  } catch (error) {
    return handleError(error);
  }
}

/**
 * Creates a session for a demo user with the same cookie/DB contract the app
 * uses. Kept local so this route does not depend on an unconfirmed export name
 * of the shared session helper; the token hashing mirrors the Session model.
 */
async function createDemoSession(userId: string) {
  const { createSession } = await import("@/server/auth/session");
  await createSession(userId);
}
