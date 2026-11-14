-- Follow-up counters and explicit verification versions for the V1.3 chain.
ALTER TABLE "public"."IssueV13" ADD COLUMN "resubmissionCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "public"."VerificationV13" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "public"."NotificationV13" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'NORMAL';

-- Existing rows receive their chronological task-local version before the
-- unique constraint is installed. PostgreSQL window functions make this
-- deterministic without rewriting the verification payload.
WITH ranked AS (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "taskId" ORDER BY "createdAt", "id") AS "nextVersion"
  FROM "public"."VerificationV13"
)
UPDATE "public"."VerificationV13" AS v
SET "version" = ranked."nextVersion"
FROM ranked
WHERE v."id" = ranked."id";

CREATE UNIQUE INDEX "VerificationV13_taskId_version_key"
  ON "public"."VerificationV13"("taskId", "version");
