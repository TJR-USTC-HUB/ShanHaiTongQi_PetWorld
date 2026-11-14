ALTER TABLE "EvidenceV13" ADD COLUMN "duplicateFlag" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EvidenceV13" ADD COLUMN "duplicateOfId" TEXT;
DROP INDEX IF EXISTS "EvidenceV13_taskId_sha256_key";
CREATE INDEX "EvidenceV13_taskId_sha256_idx" ON "EvidenceV13"("taskId", "sha256");
