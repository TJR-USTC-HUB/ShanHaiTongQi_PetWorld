-- Administrator accounts and isolated sessions.
CREATE TYPE "public"."AdminRole" AS ENUM ('REVIEWER', 'SUPPORT', 'SUPER');
CREATE TYPE "public"."AdminStatus" AS ENUM ('ACTIVE', 'DISABLED');
CREATE TYPE "public"."ComplaintStatus" AS ENUM ('SUBMITTED', 'IN_PROGRESS', 'WAITING_RESPONDENT', 'WAITING_COMPLAINANT', 'ANSWERED', 'CLOSED', 'WITHDRAWN');
CREATE TYPE "public"."ComplaintPartyRole" AS ENUM ('OWNER', 'SITTER');
ALTER TYPE "public"."ProviderStatus" ADD VALUE 'needs_more_info';

ALTER TABLE "public"."ProviderApplication"
  ADD COLUMN "healthReportExpiresAt" TIMESTAMP(3),
  ADD COLUMN "healthReportIssuedAt" TIMESTAMP(3),
  ADD COLUMN "healthReportMediaId" TEXT,
  ADD COLUMN "originLatitude" DOUBLE PRECISION,
  ADD COLUMN "originLongitude" DOUBLE PRECISION,
  ADD COLUMN "serviceRadiusM" INTEGER,
  ADD COLUMN "tierPricing" JSONB,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

ALTER TABLE "public"."ProviderProfile"
  ADD COLUMN "suspendReason" TEXT,
  ADD COLUMN "suspendedAt" TIMESTAMP(3),
  ADD COLUMN "upheldComplaintCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "public"."AdminAccount" (
  "id" TEXT PRIMARY KEY,
  "username" TEXT NOT NULL UNIQUE,
  "passwordHash" TEXT NOT NULL,
  "displayName" TEXT NOT NULL,
  "role" "public"."AdminRole" NOT NULL DEFAULT 'SUPER',
  "status" "public"."AdminStatus" NOT NULL DEFAULT 'ACTIVE',
  "failedAttempts" INTEGER NOT NULL DEFAULT 0,
  "lockedUntil" TIMESTAMP(3),
  "lastLoginAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "public"."AdminSession" (
  "id" TEXT PRIMARY KEY,
  "adminId" TEXT NOT NULL REFERENCES "public"."AdminAccount"("id") ON DELETE CASCADE,
  "tokenHash" TEXT NOT NULL UNIQUE,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AdminSession_adminId_expiresAt_idx" ON "public"."AdminSession"("adminId", "expiresAt");

CREATE TABLE "public"."AdminActionLog" (
  "id" TEXT PRIMARY KEY,
  "adminId" TEXT,
  "action" TEXT NOT NULL,
  "targetType" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "detail" JSONB NOT NULL,
  "ip" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AdminActionLog_adminId_createdAt_idx" ON "public"."AdminActionLog"("adminId", "createdAt");
CREATE INDEX "AdminActionLog_targetType_targetId_createdAt_idx" ON "public"."AdminActionLog"("targetType", "targetId", "createdAt");

CREATE TABLE "public"."ProviderReviewLog" (
  "id" TEXT PRIMARY KEY,
  "applicationId" TEXT NOT NULL REFERENCES "public"."ProviderApplication"("id") ON DELETE CASCADE,
  "applicationVersion" INTEGER NOT NULL,
  "adminId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "checklist" JSONB NOT NULL,
  "reason" TEXT,
  "idempotencyKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ProviderReviewLog_applicationId_idempotencyKey_key" ON "public"."ProviderReviewLog"("applicationId", "idempotencyKey");
CREATE INDEX "ProviderReviewLog_applicationId_createdAt_idx" ON "public"."ProviderReviewLog"("applicationId", "createdAt");

CREATE TABLE "public"."ProviderDocument" (
  "id" TEXT PRIMARY KEY,
  "applicantId" TEXT NOT NULL,
  "providerId" TEXT,
  "applicationId" TEXT REFERENCES "public"."ProviderApplication"("id") ON DELETE SET NULL,
  "type" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL UNIQUE,
  "mimeType" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "sha256" TEXT NOT NULL,
  "originalName" TEXT NOT NULL,
  "issuedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ProviderDocument_applicantId_createdAt_idx" ON "public"."ProviderDocument"("applicantId", "createdAt");
CREATE INDEX "ProviderDocument_applicationId_type_idx" ON "public"."ProviderDocument"("applicationId", "type");

CREATE TABLE "public"."Complaint" (
  "id" TEXT PRIMARY KEY,
  "complaintNo" TEXT NOT NULL UNIQUE,
  "orderId" TEXT NOT NULL REFERENCES "public"."Order"("id") ON DELETE CASCADE,
  "complainantUserId" TEXT NOT NULL,
  "complainantRole" "public"."ComplaintPartyRole" NOT NULL,
  "respondentUserId" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "mediaIds" JSONB NOT NULL,
  "requestedResolution" TEXT NOT NULL,
  "priority" TEXT NOT NULL DEFAULT 'NORMAL',
  "status" "public"."ComplaintStatus" NOT NULL DEFAULT 'SUBMITTED',
  "assigneeAdminId" TEXT,
  "acceptDueAt" TIMESTAMP(3) NOT NULL,
  "respondDueAt" TIMESTAMP(3),
  "verdict" TEXT,
  "resolutionType" TEXT,
  "refundCents" INTEGER NOT NULL DEFAULT 0,
  "refundState" TEXT NOT NULL DEFAULT 'NONE',
  "reopenCount" INTEGER NOT NULL DEFAULT 0,
  "createRequestId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "answeredAt" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "Complaint_refundCents_nonnegative" CHECK ("refundCents" >= 0)
);
CREATE UNIQUE INDEX "Complaint_complainantUserId_createRequestId_key" ON "public"."Complaint"("complainantUserId", "createRequestId");
CREATE UNIQUE INDEX "Complaint_one_open_per_order_and_complainant" ON "public"."Complaint"("orderId", "complainantUserId")
  WHERE "status" NOT IN ('CLOSED', 'WITHDRAWN');
CREATE INDEX "Complaint_orderId_status_idx" ON "public"."Complaint"("orderId", "status");
CREATE INDEX "Complaint_status_priority_createdAt_idx" ON "public"."Complaint"("status", "priority", "createdAt");

CREATE TABLE "public"."ComplaintMessage" (
  "id" TEXT PRIMARY KEY,
  "complaintId" TEXT NOT NULL REFERENCES "public"."Complaint"("id") ON DELETE CASCADE,
  "senderType" TEXT NOT NULL,
  "senderId" TEXT,
  "body" TEXT NOT NULL,
  "mediaIds" JSONB NOT NULL,
  "internal" BOOLEAN NOT NULL DEFAULT false,
  "aiDraft" BOOLEAN NOT NULL DEFAULT false,
  "idempotencyKey" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "ComplaintMessage_complaintId_idempotencyKey_key" ON "public"."ComplaintMessage"("complaintId", "idempotencyKey");
CREATE INDEX "ComplaintMessage_complaintId_createdAt_idx" ON "public"."ComplaintMessage"("complaintId", "createdAt");
