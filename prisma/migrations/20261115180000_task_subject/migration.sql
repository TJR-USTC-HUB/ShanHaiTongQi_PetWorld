-- 一次发布多只宠物：同一订单里每只宠物各有一组任务。subjectKey 为宠物 id，单只宠物时为空串（与原来一致）。
ALTER TABLE "public"."TaskV13" ADD COLUMN "subjectKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "public"."TaskV13" ADD COLUMN "subjectName" TEXT;
DROP INDEX IF EXISTS "public"."TaskV13_orderId_visitId_code_key";
CREATE UNIQUE INDEX "TaskV13_orderId_visitId_code_subjectKey_key" ON "public"."TaskV13"("orderId", "visitId", "code", "subjectKey");
