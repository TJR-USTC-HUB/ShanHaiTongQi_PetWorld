-- CreateTable
CREATE TABLE "public"."PetPocketTwin" (
    "id" TEXT NOT NULL,
    "petId" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'POCKET',
    "appearancePrompt" TEXT,
    "activeStickerId" TEXT,
    "keepsakeEnabledAt" TIMESTAMP(3),
    "remindersMuted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PetPocketTwin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetPocketAsset" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "durationMs" INTEGER,
    "sourceType" TEXT NOT NULL,
    "sourceRefId" TEXT,
    "sourceOrderId" TEXT,
    "sourceAssetId" TEXT,
    "sourceEvidenceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetPocketAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetCarePostcard" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceRefId" TEXT NOT NULL,
    "orderId" TEXT,
    "title" TEXT NOT NULL,
    "storyText" TEXT NOT NULL,
    "assetIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "modelMode" TEXT NOT NULL,
    "modelProvider" TEXT,
    "profileVersion" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'UNREAD',
    "collectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetCarePostcard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetMomentSticker" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "postcardId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "posterAssetId" TEXT NOT NULL,
    "motionAssetId" TEXT,
    "exportAssetId" TEXT,
    "sourceAssetIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isAccepted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetMomentSticker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetVoiceClip" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "postcardId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "moodTag" TEXT NOT NULL DEFAULT 'general',
    "assetId" TEXT NOT NULL,
    "sourceAssetId" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "startMs" INTEGER NOT NULL DEFAULT 0,
    "isAccepted" BOOLEAN NOT NULL DEFAULT false,
    "confirmedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetVoiceClip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetKeepsakeLetter" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "ownerContent" TEXT NOT NULL,
    "replyContent" TEXT NOT NULL,
    "citedPostcardId" TEXT,
    "modelMode" TEXT NOT NULL,
    "modelProvider" TEXT,
    "requestKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetKeepsakeLetter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetPocketMessage" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "userContent" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "emotionCode" TEXT NOT NULL,
    "modelMode" TEXT NOT NULL,
    "modelProvider" TEXT,
    "citedPostcardId" TEXT,
    "requestKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PetPocketMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."PetPocketJob" (
    "id" TEXT NOT NULL,
    "twinId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "input" JSONB NOT NULL,
    "result" JSONB,
    "errorCode" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "requestKey" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PetPocketJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PetPocketTwin_petId_key" ON "public"."PetPocketTwin"("petId");

-- CreateIndex
CREATE UNIQUE INDEX "PetPocketAsset_storageKey_key" ON "public"."PetPocketAsset"("storageKey");

-- CreateIndex
CREATE INDEX "PetPocketAsset_twinId_kind_createdAt_idx" ON "public"."PetPocketAsset"("twinId", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "PetPocketAsset_twinId_sha256_idx" ON "public"."PetPocketAsset"("twinId", "sha256");

-- CreateIndex
CREATE INDEX "PetCarePostcard_twinId_status_createdAt_idx" ON "public"."PetCarePostcard"("twinId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PetCarePostcard_twinId_sourceType_sourceRefId_key" ON "public"."PetCarePostcard"("twinId", "sourceType", "sourceRefId");

-- CreateIndex
CREATE INDEX "PetMomentSticker_twinId_isAccepted_createdAt_idx" ON "public"."PetMomentSticker"("twinId", "isAccepted", "createdAt");

-- CreateIndex
CREATE INDEX "PetVoiceClip_twinId_isAccepted_createdAt_idx" ON "public"."PetVoiceClip"("twinId", "isAccepted", "createdAt");

-- CreateIndex
CREATE INDEX "PetKeepsakeLetter_twinId_createdAt_idx" ON "public"."PetKeepsakeLetter"("twinId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PetKeepsakeLetter_twinId_requestKey_key" ON "public"."PetKeepsakeLetter"("twinId", "requestKey");

-- CreateIndex
CREATE INDEX "PetPocketMessage_twinId_createdAt_idx" ON "public"."PetPocketMessage"("twinId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PetPocketMessage_twinId_requestKey_key" ON "public"."PetPocketMessage"("twinId", "requestKey");

-- CreateIndex
CREATE INDEX "PetPocketJob_status_createdAt_idx" ON "public"."PetPocketJob"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PetPocketJob_twinId_requestKey_key" ON "public"."PetPocketJob"("twinId", "requestKey");

-- AddForeignKey
ALTER TABLE "public"."PetPocketTwin" ADD CONSTRAINT "PetPocketTwin_petId_fkey" FOREIGN KEY ("petId") REFERENCES "public"."Pet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetPocketAsset" ADD CONSTRAINT "PetPocketAsset_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetPocketAsset" ADD CONSTRAINT "PetPocketAsset_sourceAssetId_fkey" FOREIGN KEY ("sourceAssetId") REFERENCES "public"."PetPocketAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetCarePostcard" ADD CONSTRAINT "PetCarePostcard_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetMomentSticker" ADD CONSTRAINT "PetMomentSticker_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetMomentSticker" ADD CONSTRAINT "PetMomentSticker_postcardId_fkey" FOREIGN KEY ("postcardId") REFERENCES "public"."PetCarePostcard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetVoiceClip" ADD CONSTRAINT "PetVoiceClip_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetVoiceClip" ADD CONSTRAINT "PetVoiceClip_postcardId_fkey" FOREIGN KEY ("postcardId") REFERENCES "public"."PetCarePostcard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetKeepsakeLetter" ADD CONSTRAINT "PetKeepsakeLetter_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetPocketMessage" ADD CONSTRAINT "PetPocketMessage_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."PetPocketJob" ADD CONSTRAINT "PetPocketJob_twinId_fkey" FOREIGN KEY ("twinId") REFERENCES "public"."PetPocketTwin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

