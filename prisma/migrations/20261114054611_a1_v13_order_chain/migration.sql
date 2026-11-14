-- CreateEnum
CREATE TYPE "OrderSource" AS ENUM ('MERCHANT_OWNED', 'PLATFORM_MATCHED');

-- CreateEnum
CREATE TYPE "OrderStatusV13" AS ENUM ('DRAFT', 'NEEDS_INFO', 'PLAN_REVIEW', 'PROVIDER_PENDING', 'CONFIRMED', 'IN_PROGRESS', 'SUBMITTED', 'ACCEPTANCE_PENDING', 'COMPLETED', 'ARCHIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "IssueStatusV13" AS ENUM ('OPEN', 'WAITING_RESUBMISSION', 'RECHECKING', 'HUMAN_REVIEW', 'RESOLVED', 'UNRESOLVED');

-- CreateEnum
CREATE TYPE "FulfillmentStateV13" AS ENUM ('SELF_REPORTED', 'EVIDENCE_SUPPORTED', 'INSUFFICIENT', 'INCONSISTENT', 'HUMAN_REVIEW', 'HUMAN_CONFIRMED');

-- CreateEnum
CREATE TYPE "LocationStateV13" AS ENUM ('LOCATION_PLAUSIBLE', 'LOCATION_UNVERIFIED', 'LOCATION_FLAGGED');

-- CreateEnum
CREATE TYPE "BillingStateV13" AS ENUM ('SIMULATED', 'INVOICED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TaskStatusV13" AS ENUM ('PENDING', 'IN_PROGRESS', 'SUBMITTED');

-- CreateEnum
CREATE TYPE "ReportStatusV13" AS ENUM ('DRAFT', 'READY_FOR_REVIEW', 'ACCEPTED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "CaptureTokenStatusV13" AS ENUM ('ISSUED', 'CONSUMED', 'EXPIRED');

-- AlterTable
ALTER TABLE "ProviderProfile" ADD COLUMN     "demoFlag" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "serviceRadiusM" INTEGER;

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "source" "OrderSource" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "providerId" TEXT,
    "sitterId" TEXT,
    "serviceType" TEXT NOT NULL DEFAULT 'CAT_HOME_VISIT',
    "status" "OrderStatusV13" NOT NULL DEFAULT 'DRAFT',
    "requestRaw" TEXT,
    "requestParsed" JSONB,
    "district" TEXT,
    "addressRef" TEXT,
    "priceCents" INTEGER,
    "pricingSnapshot" JSONB,
    "ownerConfirmedAt" TIMESTAMP(3),
    "providerConfirmedAt" TIMESTAMP(3),
    "sourceLockedAt" TIMESTAMP(3),
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareContractV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "schemaVersion" TEXT NOT NULL DEFAULT '1.3',
    "content" JSONB NOT NULL,
    "requiredEvidence" JSONB NOT NULL,
    "verificationQuestions" JSONB NOT NULL,
    "contractHash" TEXT NOT NULL,
    "approvalStatus" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvedByOwnerAt" TIMESTAMP(3),
    "acceptedByProviderAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareContractV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sitterId" TEXT,
    "plannedStart" TIMESTAMP(3),
    "plannedEnd" TIMESTAMP(3),
    "checkinState" TEXT NOT NULL DEFAULT 'PENDING',
    "checkoutState" TEXT NOT NULL DEFAULT 'PENDING',
    "checkinAt" TIMESTAMP(3),
    "checkoutAt" TIMESTAMP(3),
    "checkinLocation" JSONB,
    "checkoutLocation" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TaskV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "contractVersion" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "sequenceNo" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "instruction" TEXT NOT NULL,
    "requiredEvidence" JSONB NOT NULL,
    "verificationQuestions" JSONB NOT NULL,
    "status" "TaskStatusV13" NOT NULL DEFAULT 'PENDING',
    "fulfillmentState" "FulfillmentStateV13" NOT NULL DEFAULT 'SELF_REPORTED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TaskV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CaptureTokenV13" (
    "id" TEXT NOT NULL,
    "tokenDigest" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "status" "CaptureTokenStatusV13" NOT NULL DEFAULT 'ISSUED',
    "consumedUploadId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CaptureTokenV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EvidenceV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "visitId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "uploaderId" TEXT NOT NULL,
    "sourceState" TEXT NOT NULL,
    "evidenceRole" TEXT NOT NULL,
    "originalObjectKey" TEXT NOT NULL,
    "previewObjectKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EvidenceV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IssueV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "taskId" TEXT,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'MEDIUM',
    "status" "IssueStatusV13" NOT NULL DEFAULT 'OPEN',
    "assignedTo" TEXT,
    "reason" TEXT NOT NULL,
    "resolution" JSONB,
    "parentVerificationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IssueV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderEventV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "actorId" TEXT,
    "payload" JSONB NOT NULL,
    "traceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderEventV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "contractVersion" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "status" "ReportStatusV13" NOT NULL DEFAULT 'DRAFT',
    "acceptedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportV13_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingEntryV13" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "feeType" TEXT NOT NULL,
    "grossAmountCents" INTEGER NOT NULL,
    "platformFeeCents" INTEGER NOT NULL,
    "providerShareCents" INTEGER NOT NULL,
    "state" "BillingStateV13" NOT NULL DEFAULT 'SIMULATED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingEntryV13_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Order_ownerId_status_idx" ON "Order"("ownerId", "status");

-- CreateIndex
CREATE INDEX "Order_providerId_status_idx" ON "Order"("providerId", "status");

-- CreateIndex
CREATE INDEX "Order_source_status_idx" ON "Order"("source", "status");

-- CreateIndex
CREATE INDEX "CareContractV13_orderId_approvalStatus_idx" ON "CareContractV13"("orderId", "approvalStatus");

-- CreateIndex
CREATE UNIQUE INDEX "CareContractV13_orderId_version_key" ON "CareContractV13"("orderId", "version");

-- CreateIndex
CREATE INDEX "VisitV13_orderId_createdAt_idx" ON "VisitV13"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "TaskV13_visitId_status_idx" ON "TaskV13"("visitId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TaskV13_orderId_visitId_code_key" ON "TaskV13"("orderId", "visitId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "CaptureTokenV13_tokenDigest_key" ON "CaptureTokenV13"("tokenDigest");

-- CreateIndex
CREATE INDEX "CaptureTokenV13_orderId_visitId_taskId_idx" ON "CaptureTokenV13"("orderId", "visitId", "taskId");

-- CreateIndex
CREATE INDEX "EvidenceV13_orderId_visitId_idx" ON "EvidenceV13"("orderId", "visitId");

-- CreateIndex
CREATE UNIQUE INDEX "EvidenceV13_taskId_sha256_key" ON "EvidenceV13"("taskId", "sha256");

-- CreateIndex
CREATE INDEX "IssueV13_orderId_status_idx" ON "IssueV13"("orderId", "status");

-- CreateIndex
CREATE INDEX "OrderEventV13_orderId_createdAt_idx" ON "OrderEventV13"("orderId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderEventV13_orderId_eventType_idempotencyKey_key" ON "OrderEventV13"("orderId", "eventType", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ReportV13_orderId_status_idx" ON "ReportV13"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReportV13_orderId_version_key" ON "ReportV13"("orderId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "BillingEntryV13_orderId_feeType_key" ON "BillingEntryV13"("orderId", "feeType");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_petId_fkey" FOREIGN KEY ("petId") REFERENCES "Pet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "ProviderProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContractV13" ADD CONSTRAINT "CareContractV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitV13" ADD CONSTRAINT "VisitV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskV13" ADD CONSTRAINT "TaskV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TaskV13" ADD CONSTRAINT "TaskV13_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "VisitV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceV13" ADD CONSTRAINT "EvidenceV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceV13" ADD CONSTRAINT "EvidenceV13_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "VisitV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EvidenceV13" ADD CONSTRAINT "EvidenceV13_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "TaskV13"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssueV13" ADD CONSTRAINT "IssueV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IssueV13" ADD CONSTRAINT "IssueV13_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "TaskV13"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderEventV13" ADD CONSTRAINT "OrderEventV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportV13" ADD CONSTRAINT "ReportV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillingEntryV13" ADD CONSTRAINT "BillingEntryV13_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
