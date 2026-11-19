-- CreateEnum
CREATE TYPE "public"."KnowledgeCardStatus" AS ENUM ('DRAFT', 'REVIEWED', 'RETIRED');

-- CreateEnum
CREATE TYPE "public"."KnowledgeOrigin" AS ENUM ('SEED', 'SIGNAL', 'VET');

-- CreateEnum
CREATE TYPE "public"."KnowledgeSignalStatus" AS ENUM ('NEW', 'DRAFTED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "public"."AnswerReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'CORRECTED', 'DISCARDED');

-- CreateTable
CREATE TABLE "public"."KnowledgeCard" (
    "id" TEXT NOT NULL,
    "library" TEXT NOT NULL,
    "status" "public"."KnowledgeCardStatus" NOT NULL DEFAULT 'DRAFT',
    "origin" "public"."KnowledgeOrigin" NOT NULL,
    "content" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeCard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."KnowledgeReview" (
    "id" TEXT NOT NULL,
    "cardId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB,
    "note" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."KnowledgeSignal" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" "public"."KnowledgeSignalStatus" NOT NULL DEFAULT 'NEW',
    "text" TEXT NOT NULL,
    "detail" JSONB NOT NULL,
    "orderId" TEXT,
    "taskId" TEXT,
    "cardId" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AnswerReview" (
    "id" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "output" TEXT NOT NULL,
    "cardIds" TEXT[],
    "status" "public"."AnswerReviewStatus" NOT NULL DEFAULT 'PENDING',
    "correctedText" TEXT,
    "note" TEXT,
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "KnowledgeCard_library_status_idx" ON "public"."KnowledgeCard"("library", "status");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeReview_idempotencyKey_key" ON "public"."KnowledgeReview"("idempotencyKey");

-- CreateIndex
CREATE INDEX "KnowledgeReview_cardId_createdAt_idx" ON "public"."KnowledgeReview"("cardId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeSignal_dedupeKey_key" ON "public"."KnowledgeSignal"("dedupeKey");

-- CreateIndex
CREATE INDEX "KnowledgeSignal_status_updatedAt_idx" ON "public"."KnowledgeSignal"("status", "updatedAt");

-- CreateIndex
CREATE INDEX "AnswerReview_status_createdAt_idx" ON "public"."AnswerReview"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "public"."KnowledgeReview" ADD CONSTRAINT "KnowledgeReview_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "public"."KnowledgeCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

