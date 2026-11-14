-- Chain fulfillment records: deterministic verification snapshots and owner notifications.
CREATE TABLE "public"."VerificationV13" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "visitId" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "contractVersion" INTEGER NOT NULL,
  "evidenceIds" TEXT[] NOT NULL,
  "ruleFindings" JSONB NOT NULL,
  "fulfillmentState" "public"."FulfillmentStateV13" NOT NULL,
  "reason" TEXT,
  "recommendedAction" TEXT,
  "traceId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VerificationV13_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "public"."NotificationV13" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "orderId" TEXT,
  "issueId" TEXT,
  "type" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "traceId" TEXT NOT NULL,
  "readAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NotificationV13_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "VerificationV13_taskId_createdAt_idx" ON "public"."VerificationV13"("taskId", "createdAt");
CREATE INDEX "VerificationV13_orderId_createdAt_idx" ON "public"."VerificationV13"("orderId", "createdAt");
CREATE INDEX "NotificationV13_userId_createdAt_idx" ON "public"."NotificationV13"("userId", "createdAt");
CREATE INDEX "NotificationV13_orderId_createdAt_idx" ON "public"."NotificationV13"("orderId", "createdAt");
ALTER TABLE "public"."VerificationV13" ADD CONSTRAINT "VerificationV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."VerificationV13" ADD CONSTRAINT "VerificationV13_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "public"."VisitV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."VerificationV13" ADD CONSTRAINT "VerificationV13_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "public"."TaskV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."NotificationV13" ADD CONSTRAINT "NotificationV13_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."NotificationV13" ADD CONSTRAINT "NotificationV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."TaskV13" ADD COLUMN "submission" JSONB;
ALTER TABLE "public"."TaskV13" ADD COLUMN "submittedAt" TIMESTAMP(3);
