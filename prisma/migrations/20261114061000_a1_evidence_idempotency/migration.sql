ALTER TABLE "EvidenceV13" ADD COLUMN "captureTokenId" TEXT;
ALTER TABLE "EvidenceV13" ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "EvidenceV13_taskId_idempotencyKey_key" ON "EvidenceV13"("taskId", "idempotencyKey");
