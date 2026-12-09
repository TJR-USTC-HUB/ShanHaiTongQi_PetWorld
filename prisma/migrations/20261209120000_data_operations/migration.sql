-- CreateTable
CREATE TABLE "public"."OrderViewPreference" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "hiddenAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderViewPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."OrderCancellationRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "decisionReason" TEXT,
    "decidedById" TEXT,
    "decidedByType" TEXT,
    "decidedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderCancellationRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."ManagedRecordState" (
    "id" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "disabledAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "changedByAdminId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ManagedRecordState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."DataMaintenanceJob" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PREVIEW',
    "createdByAdminId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "backup" JSONB,
    "result" JSONB,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DataMaintenanceJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."DemoDataSet" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scenario" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "providerUserId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "manifest" JSONB NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdByAdminId" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "initializedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemoDataSet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderViewPreference_userId_hiddenAt_idx" ON "public"."OrderViewPreference"("userId", "hiddenAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderViewPreference_orderId_userId_key" ON "public"."OrderViewPreference"("orderId", "userId");

-- CreateIndex
CREATE INDEX "OrderCancellationRequest_orderId_status_idx" ON "public"."OrderCancellationRequest"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCancellationRequest_orderId_idempotencyKey_key" ON "public"."OrderCancellationRequest"("orderId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "ManagedRecordState_resource_archivedAt_idx" ON "public"."ManagedRecordState"("resource", "archivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ManagedRecordState_resource_recordId_key" ON "public"."ManagedRecordState"("resource", "recordId");

-- CreateIndex
CREATE UNIQUE INDEX "DataMaintenanceJob_requestKey_key" ON "public"."DataMaintenanceJob"("requestKey");

-- CreateIndex
CREATE INDEX "DataMaintenanceJob_createdByAdminId_createdAt_idx" ON "public"."DataMaintenanceJob"("createdByAdminId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DemoDataSet_requestKey_key" ON "public"."DemoDataSet"("requestKey");

-- CreateIndex
CREATE INDEX "DemoDataSet_createdByAdminId_createdAt_idx" ON "public"."DemoDataSet"("createdByAdminId", "createdAt");

-- AddForeignKey
ALTER TABLE "public"."OrderViewPreference" ADD CONSTRAINT "OrderViewPreference_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OrderViewPreference" ADD CONSTRAINT "OrderViewPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OrderCancellationRequest" ADD CONSTRAINT "OrderCancellationRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."OrderCancellationRequest" ADD CONSTRAINT "OrderCancellationRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

