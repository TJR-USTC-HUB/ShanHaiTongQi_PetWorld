-- Extend model usage telemetry without storing prompts, responses, or credentials.
ALTER TABLE "UsageLog" ADD COLUMN IF NOT EXISTS "orderId" TEXT;
ALTER TABLE "UsageLog" ADD COLUMN IF NOT EXISTS "cacheHit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "UsageLog" ADD COLUMN IF NOT EXISTS "durationMs" INTEGER;
ALTER TABLE "UsageLog" ADD COLUMN IF NOT EXISTS "fallback" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "UsageLog" ADD COLUMN IF NOT EXISTS "fallbackReason" TEXT;

CREATE INDEX IF NOT EXISTS "UsageLog_orderId_createdAt_idx" ON "UsageLog"("orderId", "createdAt");
