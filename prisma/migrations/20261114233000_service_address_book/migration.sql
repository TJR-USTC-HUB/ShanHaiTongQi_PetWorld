CREATE TABLE "public"."ServiceAddress" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "city" TEXT NOT NULL DEFAULT '北京市',
    "district" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceAddress_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "public"."ServiceAddress"
ADD CONSTRAINT "ServiceAddress_ownerId_fkey"
FOREIGN KEY ("ownerId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "ServiceAddress_ownerId_updatedAt_idx"
ON "public"."ServiceAddress"("ownerId", "updatedAt");

CREATE UNIQUE INDEX "ServiceAddress_one_default_per_owner_idx"
ON "public"."ServiceAddress"("ownerId") WHERE "isDefault" = true;

ALTER TABLE "public"."Order" ADD COLUMN "serviceAddressSnapshot" JSONB;
