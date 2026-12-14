import { jsonOk, jsonError } from "@/app/api/_utils";
import { getCurrentUser } from "@/server/auth/session";
import { prisma } from "@/server/db";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return jsonError("UNAUTHORIZED", "请先登录", 401);
  const profile = await prisma.providerProfile.findFirst({
    where: { userId: user.id, type: "individual" },
    select: { status: true, isListed: true },
  });
  const sitterListed = Boolean(profile?.status === "approved" && profile.isListed);
  return jsonOk({
    user: {
      id: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      role: user.role,
      demoKey: user.demoKey,
      sitterListed,
      phone: user.phone ?? null,
    },
  });
}
