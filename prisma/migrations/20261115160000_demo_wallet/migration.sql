-- 演示用模拟余额：每个用户默认 ¥500（50000 分）。付款只在站内扣减模拟余额并记账，
-- 不涉及任何真实支付、代收或分账；界面与记录都标注“模拟”。
ALTER TABLE "public"."User" ADD COLUMN "walletCents" INTEGER NOT NULL DEFAULT 50000;

CREATE TABLE "public"."WalletEntry" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orderId" TEXT,
    "kind" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "balanceAfterCents" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WalletEntry_idempotencyKey_key" ON "public"."WalletEntry"("idempotencyKey");
-- 同一订单只能有一笔订单付款，避免重复扣款
CREATE UNIQUE INDEX "WalletEntry_orderId_kind_key" ON "public"."WalletEntry"("orderId", "kind");
CREATE INDEX "WalletEntry_userId_createdAt_idx" ON "public"."WalletEntry"("userId", "createdAt");

ALTER TABLE "public"."WalletEntry" ADD CONSTRAINT "WalletEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "public"."WalletEntry" ADD CONSTRAINT "WalletEntry_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "public"."Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
