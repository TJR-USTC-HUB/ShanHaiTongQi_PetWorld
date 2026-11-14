-- Keep a request idempotent across event types as required by V1.3.
CREATE UNIQUE INDEX "OrderEventV13_orderId_idempotencyKey_key" ON "OrderEventV13"("orderId", "idempotencyKey");
