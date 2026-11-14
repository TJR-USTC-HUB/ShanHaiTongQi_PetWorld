CREATE TYPE "public"."AgentInteractionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED');

CREATE TABLE "public"."AgentInteraction" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "toolName" TEXT NOT NULL,
  "audience" TEXT NOT NULL,
  "input" JSONB NOT NULL,
  "status" "public"."AgentInteractionStatus" NOT NULL DEFAULT 'PENDING',
  "result" JSONB,
  "activeKey" TEXT,
  "idempotencyKey" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "respondedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentInteraction_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AgentInteraction_activeKey_key" ON "public"."AgentInteraction"("activeKey");
CREATE UNIQUE INDEX "AgentInteraction_orderId_idempotencyKey_key" ON "public"."AgentInteraction"("orderId", "idempotencyKey");
CREATE INDEX "AgentInteraction_orderId_status_idx" ON "public"."AgentInteraction"("orderId", "status");
CREATE INDEX "AgentInteraction_actorId_status_idx" ON "public"."AgentInteraction"("actorId", "status");
ALTER TABLE "public"."AgentInteraction" ADD CONSTRAINT "AgentInteraction_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."AgentInteraction" ADD CONSTRAINT "AgentInteraction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "public"."AgentRun" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "skillVersionHash" TEXT NOT NULL,
  "memoryVersion" INTEGER NOT NULL,
  "modelMode" TEXT NOT NULL,
  "steps" INTEGER NOT NULL DEFAULT 0,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL,
  "traceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentRun_orderId_stage_createdAt_idx" ON "public"."AgentRun"("orderId", "stage", "createdAt");
ALTER TABLE "public"."AgentRun" ADD CONSTRAINT "AgentRun_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "public"."AgentToolCall" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "runId" TEXT,
  "stage" TEXT NOT NULL,
  "toolName" TEXT NOT NULL,
  "inputDigest" TEXT NOT NULL,
  "outputDigest" TEXT,
  "inputRedacted" JSONB,
  "outputRedacted" JSONB,
  "durationMs" INTEGER,
  "isError" BOOLEAN NOT NULL DEFAULT false,
  "degraded" BOOLEAN NOT NULL DEFAULT false,
  "traceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentToolCall_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentToolCall_orderId_createdAt_idx" ON "public"."AgentToolCall"("orderId", "createdAt");
CREATE INDEX "AgentToolCall_runId_createdAt_idx" ON "public"."AgentToolCall"("runId", "createdAt");
ALTER TABLE "public"."AgentToolCall" ADD CONSTRAINT "AgentToolCall_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."AgentToolCall" ADD CONSTRAINT "AgentToolCall_runId_fkey" FOREIGN KEY ("runId") REFERENCES "public"."AgentRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "public"."OrderAgentContext" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "intake" JSONB NOT NULL,
  "plan" JSONB NOT NULL,
  "verification" JSONB NOT NULL,
  "summary" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderAgentContext_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderAgentContext_orderId_key" ON "public"."OrderAgentContext"("orderId");
CREATE INDEX "OrderAgentContext_orderId_version_idx" ON "public"."OrderAgentContext"("orderId", "version");
ALTER TABLE "public"."OrderAgentContext" ADD CONSTRAINT "OrderAgentContext_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
