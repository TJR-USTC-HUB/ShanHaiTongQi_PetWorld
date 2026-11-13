import { prisma } from "@/server/db";
import { createSession } from "@/server/auth/session";
import { demoKeySchema } from "@/lib/schemas";
export async function loginDemo(demoKeyInput: string) {
  if (process.env.DEMO_MODE !== "true") throw new Error("DEMO_MODE_REQUIRED");
  const demoKey = demoKeySchema.parse(demoKeyInput);
  const user = await prisma.user.findUnique({ where: { demoKey } });
  if (!user) throw new Error("演示账号尚未初始化，请先运行 pnpm db:seed");
  await createSession(user.id); return user;
}
