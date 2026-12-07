import { randomUUID } from "node:crypto";
import { requireCurrentUser, v5JsonError, v5JsonOk } from "@/lib/auth/guard";
import { seedNainiuDemoForUser } from "@/server/pocket/demo-nainiu";

/** 为新注册/新知乎登录用户按需一键导入示例宠物「奶牛」及完整口袋空间、明信片、贴纸与原声演示素材。 */
export async function POST() {
  const traceId = randomUUID();
  try {
    const user = await requireCurrentUser();
    const result = await seedNainiuDemoForUser(user.id, { createCompletedOrder: true });
    return v5JsonOk({ pet: result.pet, created: result.created }, traceId, result.created ? 201 : 200);
  } catch (error) {
    return v5JsonError(error, traceId);
  }
}
