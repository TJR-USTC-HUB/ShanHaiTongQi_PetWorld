CREATE TABLE "AgentSession" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "phase" TEXT NOT NULL DEFAULT 'INTAKE',
  "orderId" TEXT,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "context" JSONB NOT NULL,
  "petDrafts" JSONB NOT NULL,
  "requestDraft" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentSession_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "AgentMessage" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "card" JSONB,
  "clientMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AgentSession_ownerId_updatedAt_idx" ON "AgentSession"("ownerId", "updatedAt");
CREATE INDEX "AgentSession_orderId_idx" ON "AgentSession"("orderId");
CREATE UNIQUE INDEX "AgentMessage_sessionId_clientMessageId_key" ON "AgentMessage"("sessionId", "clientMessageId");
CREATE INDEX "AgentMessage_sessionId_createdAt_idx" ON "AgentMessage"("sessionId", "createdAt");
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentMessage" ADD CONSTRAINT "AgentMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
