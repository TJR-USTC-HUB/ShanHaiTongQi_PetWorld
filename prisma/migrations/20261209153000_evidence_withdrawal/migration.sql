-- Immutable evidence withdrawal: mark instead of delete.
-- Withdrawn rows must keep original evidence references and the storage
-- files for audit; readers filter on withdrawnAt IS NULL for active use.

ALTER TABLE "EvidenceV13"
  ADD COLUMN "withdrawnAt" TIMESTAMP(3),
  ADD COLUMN "withdrawnById" TEXT,
  ADD COLUMN "withdrawalReason" TEXT;

CREATE INDEX "EvidenceV13_withdrawnAt_idx" ON "EvidenceV13"("withdrawnAt");
