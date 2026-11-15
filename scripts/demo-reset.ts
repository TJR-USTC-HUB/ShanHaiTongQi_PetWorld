import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { seedDemo } from "../prisma/seed";

/** Reset only the controlled demo identities and their order data. */
const prisma = new PrismaClient();

async function main() {
  const users = await prisma.user.findMany({ where: { demoKey: { in: ["A", "B", "C", "ADMIN"] } }, select: { id: true } });
  const ids = users.map((user) => user.id);
  const deleted = await prisma.$transaction(async (tx) => {
    const orders = await tx.order.deleteMany({ where: { OR: [{ ownerId: { in: ids } }, { sitterId: { in: ids } }] } });
    await tx.agentSession.deleteMany({ where: { ownerId: { in: ids } } });
    await tx.session.deleteMany({ where: { userId: { in: ids } } });
    return orders.count;
  });
  await seedDemo();
  console.log(`[demo:reset] PASS resetOrders=${deleted}`);
}

main().catch((error) => { console.error(`[demo:reset] FAIL ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }).finally(() => prisma.$disconnect());
