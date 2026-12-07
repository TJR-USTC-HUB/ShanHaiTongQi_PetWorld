import "dotenv/config";
import { UserRole } from "@prisma/client";
import { prisma } from "../src/server/db";
import { seedNainiuDemoForUser } from "../src/server/pocket/demo-nainiu";

function parsePhoneArg(argv: string[]) {
  const idx = argv.indexOf("--phone");
  if (idx >= 0 && argv[idx + 1]?.trim()) return argv[idx + 1].trim();
  const inline = argv.find((arg) => arg.startsWith("--phone="));
  return inline ? inline.slice("--phone=".length).trim() : null;
}

async function resolveTargetUsers(phone: string | null) {
  if (phone) {
    let user = await prisma.user.findUnique({ where: { phone } });
    if (!user) {
      user = await prisma.user.create({
        data: {
          phone,
          displayName: `用户${phone.slice(-4)}`,
          role: UserRole.USER,
        },
      });
    }
    return [user];
  }

  const targets = [];
  const demoA = await prisma.user.findUnique({ where: { demoKey: "A" } });
  if (demoA) targets.push(demoA);
  const user0098 = await prisma.user.findUnique({ where: { phone: "13900000098" } });
  if (user0098 && !targets.some((item) => item.id === user0098.id)) targets.push(user0098);
  if (!targets.length) {
    throw new Error("未找到演示账号 A 或手机号 13900000098 用户，请先执行 pnpm db:seed 或通过 --phone 指定手机号");
  }
  return targets;
}

async function main() {
  const phone = parsePhoneArg(process.argv.slice(2));
  const users = await resolveTargetUsers(phone);
  for (const user of users) {
    const slug = user.demoKey === "A" ? "nainiu-demo" : `nainiu-${user.phone?.slice(-4) || user.id.slice(-4)}`;
    const result = await seedNainiuDemoForUser(user.id, {
      slug,
      reuseExistingPet: true,
      createCompletedOrder: true,
    });
    console.log(
      `[demo:seed-nainiu] user=${user.displayName} (${user.phone || user.id}) pet=${result.pet.name} (${result.pet.id}) created=${result.created} populated=${result.populated}`,
    );
  }
}

main()
  .catch((error) => {
    console.error(`[demo:seed-nainiu] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
