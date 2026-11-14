-- A SUCCESS payment is only a verified provider fact. PostgreSQL CHECK
-- expressions use three-valued logic, so evidence_type must be explicitly
-- non-null rather than relying on `IN (...)` alone.
ALTER TABLE integration.payment_orders
  DROP CONSTRAINT IF EXISTS payment_orders_check1;

ALTER TABLE integration.payment_orders
  ADD CONSTRAINT payment_orders_success_evidence_check CHECK (
    status <> 'SUCCESS' OR (
      external_payment_id IS NOT NULL
      AND mchid IS NOT NULL
      AND out_trade_no IS NOT NULL
      AND transaction_id IS NOT NULL
      AND success_time IS NOT NULL
      AND evidence_type IS NOT NULL
      AND evidence_type IN ('WECHAT_NOTIFY_VERIFIED', 'WECHAT_QUERY_VERIFIED', 'LEGACY_RECONCILED')
    )
  );
