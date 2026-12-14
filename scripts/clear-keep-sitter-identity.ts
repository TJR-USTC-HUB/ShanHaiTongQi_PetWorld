/**
 * Local one-shot: wipe business data, keep only sitter identity
 * (User + ProviderProfile where userId is set). No orders. Keep ADMIN users
 * and AdminAccount. Does not print secrets.
 *
 *   pnpm exec tsx scripts/clear-keep-sitter-identity.ts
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

const KEEP_TABLES = new Set(["User", "ProviderProfile", "AdminAccount", "_prisma_migrations"]);

async function main() {
  const sitters = await prisma.providerProfile.findMany({
    where: { userId: { not: null } },
    select: {
      id: true,
      userId: true,
      businessName: true,
      status: true,
      isListed: true,
      type: true,
    },
  });
  const sitterUserIds = [...new Set(sitters.map((row) => row.userId!).filter(Boolean))];
  const sitterUsers = sitterUserIds.length
    ? await prisma.user.findMany({
        where: { id: { in: sitterUserIds } },
        select: { id: true, displayName: true, phone: true, demoKey: true, role: true },
      })
    : [];
  const sitterById = new Map(sitterUsers.map((u) => [u.id, u]));
  const adminUsers = await prisma.user.findMany({
    where: { role: UserRole.ADMIN },
    select: { id: true, displayName: true, demoKey: true },
  });
  const keepUserIds = [...new Set([...sitterUserIds, ...adminUsers.map((u) => u.id)])];

  const before = {
    users: await prisma.user.count(),
    providers: await prisma.providerProfile.count(),
    orders: await prisma.order.count(),
    pets: await prisma.pet.count(),
    addresses: await prisma.serviceAddress.count(),
    agentSessions: await prisma.agentSession.count(),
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

  // Drop unbound catalog profiles; keep only personal sitter identity rows.
  await prisma.providerProfile.deleteMany({ where: { userId: null } });
  if (sitterUserIds.length) {
    await prisma.providerProfile.updateMany({
      where: { userId: { in: sitterUserIds } },
      data: { linkedPublicPetIds: [] },
    });
  }

  if (keepUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { notIn: keepUserIds } } });
  } else {
    await prisma.user.deleteMany({});
  }

  // Integration schema (payments/auth bridge) if present -- best effort.
  try {
    const integrationTables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      "SELECT tablename FROM pg_tables WHERE schemaname='integration' ORDER BY tablename",
    );
    if (integrationTables.length) {
      const list = integrationTables.map((row) => `integration."${row.tablename.replace(/"/g, '""')}"`);
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list.join(", ")} RESTART IDENTITY CASCADE`);
    }
  } catch {
    // Schema may not exist in some local setups.
  }

  const afterUsers = await prisma.user.findMany({
    select: { id: true, demoKey: true, displayName: true, phone: true, role: true },
    orderBy: { createdAt: "asc" },
  });
  const afterProfiles = await prisma.providerProfile.findMany({
    where: { userId: { not: null } },
    select: { userId: true, businessName: true, status: true, isListed: true },
  });
  const profileByUser = new Map(afterProfiles.map((p) => [p.userId!, p]));
  const after = {
    users: await prisma.user.count(),
    providers: await prisma.providerProfile.count(),
    orders: await prisma.order.count(),
    pets: await prisma.pet.count(),
    addresses: await prisma.serviceAddress.count(),
    agentSessions: await prisma.agentSession.count(),
    adminAccounts: await prisma.adminAccount.count(),
  };

  console.log(JSON.stringify({
    ok: true,
    truncatedTables: truncateList.length,
    before,
    after,
    keptSitters: sitters.map((s) => {
      const user = s.userId ? sitterById.get(s.userId) : undefined;
      return {
        demoKey: user?.demoKey ?? null,
        name: user?.displayName ?? null,
        businessName: s.businessName,
        status: s.status,
        listed: s.isListed,
      };
    }),
    remainingUsers: afterUsers.map((u) => {
      const provider = profileByUser.get(u.id);
      return {
        demoKey: u.demoKey,
        name: u.displayName,
        phone: u.phone ? `${String(u.phone).slice(0, 3)}****` : null,
        role: u.role,
        sitter: provider
          ? { businessName: provider.businessName, status: provider.status, listed: provider.isListed }
          : null,
      };
    }),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
