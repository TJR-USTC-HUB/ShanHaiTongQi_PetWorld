/**
 * 按《会话归档协议》清理开发库里的旧会话。
 *   pnpm tsx scripts/archive-stale-sessions.ts            只看（不改），列出会被归档的会话和原因
 *   pnpm tsx scripts/archive-stale-sessions.ts --apply    归档符合协议的会话
 *   pnpm tsx scripts/archive-stale-sessions.ts --apply --all-unbound
 *        额外：把所有“没有订单”的未归档会话也归档（演示前一键清场，下一个需求从新会话开始）
 * 不读取、不输出任何密钥；只改会话的 phase，不删除任何数据。
 */
import { PrismaClient } from "@prisma/client";
import { classifySession } from "../src/server/conversation/session-lifecycle";

const apply = process.argv.includes("--apply");
const allUnbound = process.argv.includes("--all-unbound");
const prisma = new PrismaClient();

async function main() {
  const now = new Date();
  const rows = await prisma.agentSession.findMany({
    where: { phase: { not: "ARCHIVED" } },
    select: { id: true, ownerId: true, phase: true, orderId: true, createdAt: true, updatedAt: true, petDrafts: true, requestDraft: true, order: { select: { status: true } }, _count: { select: { messages: true } } },
  });
  const picked: Array<{ id: string; reason: string }> = [];
  for (const row of rows) {
    const verdict = classifySession({ now, phase: row.phase, createdAt: row.createdAt, updatedAt: row.updatedAt, orderStatus: row.order?.status ?? null, messageCount: row._count.messages,
      hasDrafts: (Array.isArray(row.petDrafts) && row.petDrafts.length > 0) || Boolean(row.requestDraft) });
    if (verdict.archive) picked.push({ id: row.id, reason: verdict.reason });
    else if (allUnbound && !row.order) picked.push({ id: row.id, reason: "ALL_UNBOUND（手动清场）" });
  }
  console.log(`未归档会话 ${rows.length} 个，其中 ${picked.length} 个符合归档条件：`);
  for (const item of picked) console.log(`  ${item.id}  ${item.reason}`);
  if (apply && picked.length) {
    const result = await prisma.agentSession.updateMany({ where: { id: { in: picked.map((item) => item.id) } }, data: { phase: "ARCHIVED" } });
    console.log(`已归档 ${result.count} 个。`);
  } else if (!apply) console.log("（只看，没有修改；加 --apply 才会归档）");
}
main().finally(() => prisma.$disconnect());
