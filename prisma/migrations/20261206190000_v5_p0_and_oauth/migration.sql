-- CreateEnum
CREATE TYPE "public"."CareReviewStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'REJECTED', 'SUPERSEDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "public"."CareSource" AS ENUM ('MANUAL', 'AI_EXTRACT', 'IMPORT', 'SYSTEM', 'SERVICE_REPORT');

-- CreateEnum
CREATE TYPE "public"."ConflictKind" AS ENUM ('PROFILE_FIELD', 'CARE_PATTERN', 'ALLERGY', 'MED_DOSAGE', 'DUPLICATE', 'LOW_CONFIDENCE');

-- CreateEnum
CREATE TYPE "public"."ConflictStatus" AS ENUM ('OPEN', 'ADOPTED', 'MODIFIED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "public"."CaretakerRole" AS ENUM ('FAMILY', 'SITTER', 'MERCHANT_STAFF');

-- CreateEnum
CREATE TYPE "public"."CaretakerStatus" AS ENUM ('INVITED', 'ACTIVE', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "public"."OAuthProvider" AS ENUM ('ZHIHU', 'WECHAT');

-- AlterTable
ALTER TABLE "public"."Pet" ADD COLUMN     "profileVersion" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "public"."CareEntry" ADD COLUMN     "confirmedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedBy" TEXT,
ADD COLUMN     "reviewStatus" "public"."CareReviewStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN     "shareable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "source" "public"."CareSource" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "sourceRefId" TEXT,
ADD COLUMN     "supersedesId" TEXT;

-- Existing records retain their historical confirmed/imported semantics.
UPDATE "public"."CareEntry" SET "reviewStatus" = 'CONFIRMED', "source" = 'IMPORT' WHERE "confirmedAt" IS NULL;

-- CreateTable
CREATE TABLE "public"."ShareSnapshot" (
    "id" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "orderId" TEXT,
    "createdBy" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShareSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ConflictInbox" (
    "id" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "kind" "public"."ConflictKind" NOT NULL,
    "fieldKey" TEXT NOT NULL,
    "dedupeHash" TEXT NOT NULL,
    "currentValue" JSONB,
    "proposedValue" JSONB NOT NULL,
    "source" TEXT NOT NULL,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "status" "public"."ConflictStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConflictInbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetCaretaker" (
    "id" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "public"."CaretakerRole" NOT NULL,
    "status" "public"."CaretakerStatus" NOT NULL DEFAULT 'INVITED',
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PetCaretaker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "responseBody" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."OAuthIdentity" (
    "id" TEXT NOT NULL,
    "provider" "public"."OAuthProvider" NOT NULL,
    "providerUserId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "displayName" TEXT,
    "avatarUrl" TEXT,
    "scope" TEXT,
    "rawProfile" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OAuthIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShareSnapshot_petId_createdAt_idx" ON "public"."ShareSnapshot"("petId", "createdAt");

-- CreateIndex
CREATE INDEX "ShareSnapshot_orderId_revokedAt_idx" ON "public"."ShareSnapshot"("orderId", "revokedAt");

-- CreateIndex
CREATE INDEX "ConflictInbox_petId_status_idx" ON "public"."ConflictInbox"("petId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ConflictInbox_petId_fieldKey_dedupeHash_key" ON "public"."ConflictInbox"("petId", "fieldKey", "dedupeHash");

-- CreateIndex
CREATE INDEX "PetCaretaker_petId_userId_status_idx" ON "public"."PetCaretaker"("petId", "userId", "status");

-- CreateIndex
CREATE INDEX "PetCaretaker_expiresAt_status_idx" ON "public"."PetCaretaker"("expiresAt", "status");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "public"."IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_key_key" ON "public"."IdempotencyRecord"("userId", "key");

-- CreateIndex
CREATE INDEX "OAuthIdentity_userId_provider_idx" ON "public"."OAuthIdentity"("userId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "OAuthIdentity_provider_providerUserId_key" ON "public"."OAuthIdentity"("provider", "providerUserId");

-- CreateIndex
CREATE INDEX "CareEntry_petId_type_occurredAt_idx" ON "public"."CareEntry"("petId", "type", "occurredAt");

-- CreateIndex
CREATE INDEX "PetEvent_refType_refId_idx" ON "public"."PetEvent"("refType", "refId");

-- AddForeignKey
ALTER TABLE "public"."CareEntry" ADD CONSTRAINT "CareEntry_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "public"."CareEntry"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ShareSnapshot" ADD CONSTRAINT "ShareSnapshot_petId_fkey" FOREIGN KEY ("petId") REFERENCES "public"."Pet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ShareSnapshot" ADD CONSTRAINT "ShareSnapshot_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."ConflictInbox" ADD CONSTRAINT "ConflictInbox_petId_fkey" FOREIGN KEY ("petId") REFERENCES "public"."Pet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetCaretaker" ADD CONSTRAINT "PetCaretaker_petId_fkey" FOREIGN KEY ("petId") REFERENCES "public"."Pet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetCaretaker" ADD CONSTRAINT "PetCaretaker_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OAuthIdentity" ADD CONSTRAINT "OAuthIdentity_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- PostgreSQL partial uniqueness is intentionally maintained in migration SQL.
CREATE UNIQUE INDEX IF NOT EXISTS "CareEntry_petId_source_sourceRefId_key" ON "public"."CareEntry"("petId", "source", "sourceRefId") WHERE "sourceRefId" IS NOT NULL;
