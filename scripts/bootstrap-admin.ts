import "dotenv/config";
import { prisma } from "../src/server/db";
import { hashAdminPassword } from "../src/server/admin/auth";

async function main() {
  const username = process.env.ADMIN_BOOTSTRAP_USERNAME?.trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD;
  if (!username || !password) throw new Error("请在本机 .env 设置 ADMIN_BOOTSTRAP_USERNAME 和 ADMIN_BOOTSTRAP_PASSWORD");
  const passwordHash = hashAdminPassword(password);
  await prisma.adminAccount.upsert({
    where: { username },
    update: { passwordHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null },
    create: { username, passwordHash, displayName: process.env.ADMIN_BOOTSTRAP_DISPLAY_NAME?.trim() || "后台管理员", role: "SUPER" },
  });
  console.log("管理员账号已在本机创建或更新；密码未输出。");
}

main().catch((error) => { console.error(error instanceof Error ? error.message : "管理员初始化失败"); process.exitCode = 1; })
  .finally(async () => prisma.$disconnect());
