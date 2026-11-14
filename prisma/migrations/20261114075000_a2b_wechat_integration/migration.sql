-- A2b: target-side WeChat integration ledger. No gateway secrets or business
-- rows are stored in this migration.
CREATE SCHEMA IF NOT EXISTS integration;

CREATE TABLE integration.subjects (
  id uuid PRIMARY KEY,
  project_id varchar(64) NOT NULL,
  external_subject_id varchar(128) NOT NULL,
  local_user_id text NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  phone_country_code varchar(8),
  phone_ciphertext bytea,
  phone_lookup_hmac bytea,
  phone_key_version varchar(32),
  phone_verified_at timestamptz,
  profile_version bigint NOT NULL DEFAULT 0 CHECK (profile_version >= 0),
  state varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE', 'DISABLED', 'LINK_REQUIRED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, external_subject_id),
  UNIQUE (project_id, id)
);
CREATE INDEX ix_subjects_local_user ON integration.subjects(project_id, local_user_id);
CREATE INDEX ix_subjects_phone_lookup ON integration.subjects(project_id, phone_lookup_hmac) WHERE phone_lookup_hmac IS NOT NULL;

CREATE TABLE integration.wechat_accounts (
  id uuid PRIMARY KEY,
  project_id varchar(64) NOT NULL,
  subject_row_id uuid NOT NULL,
  source_identity_id varchar(128),
  app_id varchar(64) NOT NULL,
  open_id varchar(128) NOT NULL,
  union_id varchar(128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, app_id, open_id),
  FOREIGN KEY (project_id, subject_row_id) REFERENCES integration.subjects(project_id, id) ON DELETE RESTRICT
);
CREATE INDEX ix_wechat_accounts_subject ON integration.wechat_accounts(project_id, subject_row_id);

CREATE TABLE integration.auth_intents (
  id uuid PRIMARY KEY,
  project_id varchar(64) NOT NULL,
  gateway_intent_id varchar(128) NOT NULL,
  browser_binding_hash bytea NOT NULL,
  pkce_verifier_ciphertext bytea NOT NULL,
  encryption_key_version varchar(32) NOT NULL,
  auth_result_id varchar(128),
  result_payload_hash bytea,
  completed_local_user_id text REFERENCES "User"(id) ON DELETE RESTRICT,
  status varchar(16) NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'READY', 'COMPLETED', 'FAILED', 'EXPIRED')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (project_id, gateway_intent_id),
  UNIQUE (project_id, auth_result_id),
  CHECK (status <> 'COMPLETED' OR (auth_result_id IS NOT NULL AND completed_local_user_id IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX ix_auth_intents_expiry ON integration.auth_intents(status, expires_at);

CREATE TABLE integration.payment_orders (
  id uuid PRIMARY KEY,
  project_id varchar(64) NOT NULL,
  request_idempotency_key varchar(128) NOT NULL,
  external_payment_id varchar(128),
  business_order_id text NOT NULL REFERENCES "Order"(id) ON DELETE RESTRICT,
  local_user_id text NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT,
  subject_row_id uuid,
  channel_id varchar(64) NOT NULL,
  merchant_profile_id varchar(128),
  mchid varchar(32),
  app_id varchar(64),
  payer_open_id varchar(128),
  out_trade_no varchar(32),
  transaction_id varchar(64),
  amount_total_cents integer NOT NULL CHECK (amount_total_cents > 0),
  payer_total_cents integer CHECK (payer_total_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  status varchar(16) NOT NULL DEFAULT 'CREATING' CHECK (status IN ('CREATING', 'NOTPAY', 'PAYING', 'UNKNOWN', 'SUCCESS', 'CLOSED', 'REJECTED')),
  provider_version bigint NOT NULL DEFAULT 0 CHECK (provider_version >= 0),
  evidence_type varchar(32),
  success_time timestamptz,
  exception_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, id),
  UNIQUE (project_id, request_idempotency_key),
  UNIQUE (project_id, external_payment_id),
  UNIQUE (mchid, out_trade_no),
  UNIQUE (mchid, transaction_id),
  FOREIGN KEY (project_id, subject_row_id) REFERENCES integration.subjects(project_id, id) ON DELETE RESTRICT,
  CHECK (payer_total_cents IS NULL OR payer_total_cents <= amount_total_cents),
  CHECK (status <> 'SUCCESS' OR (external_payment_id IS NOT NULL AND mchid IS NOT NULL AND out_trade_no IS NOT NULL AND transaction_id IS NOT NULL AND success_time IS NOT NULL AND evidence_type IS NOT NULL AND evidence_type IN ('WECHAT_NOTIFY_VERIFIED', 'WECHAT_QUERY_VERIFIED', 'LEGACY_RECONCILED')))
);
CREATE UNIQUE INDEX ux_payment_one_active_order ON integration.payment_orders(project_id, business_order_id) WHERE status IN ('CREATING', 'NOTPAY', 'PAYING', 'UNKNOWN');
CREATE INDEX ix_payment_business_order ON integration.payment_orders(project_id, business_order_id);
CREATE INDEX ix_payment_reconcile ON integration.payment_orders(project_id, status, updated_at);

CREATE TABLE integration.webhook_inbox (
  source varchar(64) NOT NULL,
  project_id varchar(64) NOT NULL,
  event_id varchar(128) NOT NULL,
  event_type varchar(64) NOT NULL,
  aggregate_id varchar(128) NOT NULL,
  aggregate_version bigint NOT NULL CHECK (aggregate_version >= 0),
  payload_sha256 bytea NOT NULL CHECK (octet_length(payload_sha256) = 32),
  outcome varchar(32) NOT NULL CHECK (outcome IN ('APPLIED', 'IGNORED_STALE')),
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, project_id, event_id)
);
CREATE INDEX ix_inbox_aggregate ON integration.webhook_inbox(project_id, aggregate_id, aggregate_version);

CREATE TABLE integration.business_outbox (
  id uuid PRIMARY KEY,
  project_id varchar(64) NOT NULL,
  payment_id uuid NOT NULL,
  source_event_id varchar(128) NOT NULL,
  event_type varchar(64) NOT NULL,
  business_operation_key varchar(256) NOT NULL,
  payload jsonb NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'DONE', 'DEAD_LETTER')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_owner varchar(128),
  lease_until timestamptz,
  last_error_code varchar(64),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (project_id, payment_id, event_type),
  UNIQUE (project_id, business_operation_key),
  FOREIGN KEY (project_id, payment_id) REFERENCES integration.payment_orders(project_id, id) ON DELETE RESTRICT
);
CREATE INDEX ix_business_outbox_pending ON integration.business_outbox(next_attempt_at, lease_until) WHERE status IN ('PENDING', 'PROCESSING');

ALTER TABLE "Order" ADD COLUMN "paidPaymentId" uuid;
ALTER TABLE "Order" ADD CONSTRAINT "Order_paidPaymentId_fkey" FOREIGN KEY ("paidPaymentId") REFERENCES integration.payment_orders(id) ON DELETE RESTRICT;
CREATE OR REPLACE FUNCTION integration.prevent_paid_payment_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."paidPaymentId" IS NOT NULL AND NEW."paidPaymentId" IS DISTINCT FROM OLD."paidPaymentId" THEN
    RAISE EXCEPTION 'paidPaymentId can only be set once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_paid_payment_once BEFORE UPDATE OF "paidPaymentId" ON "Order" FOR EACH ROW EXECUTE FUNCTION integration.prevent_paid_payment_change();
