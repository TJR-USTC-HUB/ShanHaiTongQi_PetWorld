/**
 * Local one-shot: wipe all business/demo data. Keep only admin login:
 * AdminAccount rows + User rows with role ADMIN. Does not print secrets.
 *
 *   pnpm exec tsx scripts/clear-admin-only.ts
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
import { PrismaClient, UserRole } from "@prisma/client";

const envLocal = resolve(process.cwd(), ".env.local");
const envFile = resolve(process.cwd(), ".env");
if (existsSync(envLocal)) config({ path: envLocal, override: true });
else if (existsSync(envFile)) config({ path: envFile, override: true });
else config();

const prisma = new PrismaClient();

const KEEP_TABLES = new Set(["User", "AdminAccount", "_prisma_migrations"]);

async function main() {
  const adminUsers = await prisma.user.findMany({
    where: { role: UserRole.ADMIN },
    select: { id: true, displayName: true, demoKey: true },
  });
  const adminAccounts = await prisma.adminAccount.findMany({
    select: { id: true, username: true, displayName: true, role: true, status: true },
  });
  const keepUserIds = adminUsers.map((u) => u.id);

  const before = {
    users: await prisma.user.count(),
    providers: await prisma.providerProfile.count(),
    orders: await prisma.order.count(),
    pets: await prisma.pet.count(),
    applications: await prisma.providerApplication.count(),
    adminAccounts: await prisma.adminAccount.count(),
  };

  const publicTables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
    "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
  );
  const truncateList = publicTables
    .map((row) => row.tablename)
    .filter((name) => !KEEP_TABLES.has(name))
    .map((name) => `"${name.replace(/"/g, '""')}"`);

  if (truncateList.length) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${truncateList.join(", ")} RESTART IDENTITY CASCADE`);
  }

  if (keepUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { notIn: keepUserIds } } });
  } else {
    await prisma.user.deleteMany({});
  }

  try {
    const integrationTables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      "SELECT tablename FROM pg_tables WHERE schemaname='integration' ORDER BY tablename",
    );
    if (integrationTables.length) {
      const list = integrationTables.map((row) => `integration."${row.tablename.replace(/"/g, '""')}"`);
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list.join(", ")} RESTART IDENTITY CASCADE`);
    }
  } catch {
    // Schema may not exist.
  }

  const after = {
    users: await prisma.user.count(),
    providers: await prisma.providerProfile.count(),
    orders: await prisma.order.count(),
    pets: await prisma.pet.count(),
    applications: await prisma.providerApplication.count(),
    adminAccounts: await prisma.adminAccount.count(),
  };

  console.log(JSON.stringify({
    ok: true,
    truncatedTables: truncateList.length,
    before,
    after,
    keptAdminUsers: adminUsers.map((u) => ({
      demoKey: u.demoKey,
      name: u.displayName,
    })),
    keptAdminAccounts: adminAccounts.map((a) => ({
      username: a.username,
      name: a.displayName,
      role: a.role,
      status: a.status,
    })),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
