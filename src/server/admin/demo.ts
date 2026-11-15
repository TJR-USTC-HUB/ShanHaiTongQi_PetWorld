import { prisma } from "@/server/db";

/** Roadshow overrides require both the local demo switch and an active SUPER session. */
export async function isDemoSuper(adminId: string) {
  if (process.env.DEMO_MODE !== "true") return false;
  return Boolean(await prisma.adminAccount.findFirst({
    where: { id: adminId, role: "SUPER", status: "ACTIVE" }, select: { id: true },
  }));
}
