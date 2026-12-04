-- Business records. Each money movement points at the ledger transaction
-- that moved the money, so every row here can be traced to entries.

CREATE TABLE topups (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES users(id),
  currency               char(3) NOT NULL REFERENCES currencies(code),
  amount                 bigint NOT NULL CHECK (amount > 0),
  provider               text NOT NULL,
  provider_ref           text,
  status                 text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  failure_reason         text,
  ledger_transaction_id  bigint REFERENCES ledger_transactions(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'succeeded') = (ledger_transaction_id IS NOT NULL))
);
CREATE INDEX topups_user_day ON topups (user_id, currency, created_at);

CREATE TABLE transfers (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user_id           uuid NOT NULL REFERENCES users(id),
  to_user_id             uuid NOT NULL REFERENCES users(id),
  currency               char(3) NOT NULL REFERENCES currencies(code),
  amount                 bigint NOT NULL CHECK (amount > 0),
  note                   text,
  ledger_transaction_id  bigint NOT NULL REFERENCES ledger_transactions(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (from_user_id <> to_user_id)
);
CREATE INDEX transfers_from_day ON transfers (from_user_id, currency, created_at);
CREATE INDEX transfers_to ON transfers (to_user_id, created_at);

-- Card style authorization holds. Money moves from the wallet into the
-- holds account on authorize, then to the merchant on capture and back to
-- the wallet on release or expiry.
CREATE TABLE holds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id),
  currency         char(3) NOT NULL REFERENCES currencies(code),
  amount           bigint NOT NULL CHECK (amount > 0),
  captured_amount  bigint NOT NULL DEFAULT 0 CHECK (captured_amount >= 0),
  released_amount  bigint NOT NULL DEFAULT 0 CHECK (released_amount >= 0),
  merchant         text NOT NULL,
  status           text NOT NULL CHECK (status IN ('authorized', 'captured', 'released', 'expired')),
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (captured_amount + released_amount <= amount),
  CHECK (status = 'authorized' OR captured_amount + released_amount = amount)
);
CREATE INDEX holds_user ON holds (user_id, created_at);
CREATE INDEX holds_expiring ON holds (expires_at) WHERE status = 'authorized';

CREATE TABLE withdrawals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id),
  currency         char(3) NOT NULL REFERENCES currencies(code),
  amount           bigint NOT NULL CHECK (amount > 0),
  destination      text NOT NULL,
  status           text NOT NULL CHECK (status IN ('requested', 'approved', 'paid', 'rejected')),
  reason           text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX withdrawals_user_day ON withdrawals (user_id, currency, created_at);
CREATE INDEX withdrawals_status ON withdrawals (status, created_at);

-- Limits in minor units. A row with user_id NULL is the default for that
-- currency and kind; a row with a user_id overrides it for that user.
CREATE TABLE limits (
  id             bigserial PRIMARY KEY,
  user_id        uuid REFERENCES users(id),
  currency       char(3) NOT NULL REFERENCES currencies(code),
  kind           text NOT NULL CHECK (kind IN ('topup', 'transfer', 'hold', 'withdrawal')),
  per_txn_max    bigint NOT NULL CHECK (per_txn_max > 0),
  daily_max      bigint NOT NULL CHECK (daily_max > 0)
);
CREATE UNIQUE INDEX limits_default ON limits (currency, kind) WHERE user_id IS NULL;
CREATE UNIQUE INDEX limits_user ON limits (user_id, currency, kind) WHERE user_id IS NOT NULL;

INSERT INTO limits (currency, kind, per_txn_max, daily_max)
SELECT c.code, k.kind, k.per_txn, k.daily
  FROM currencies c
 CROSS JOIN (VALUES
   ('topup',      500000, 1000000),
   ('transfer',   250000,  500000),
   ('hold',       250000, 1000000),
   ('withdrawal', 500000, 1000000)
 ) AS k(kind, per_txn, daily);

-- Stored responses for Idempotency-Key. One row per (actor, key).
CREATE TABLE idempotency_keys (
  actor            text NOT NULL,
  key              text NOT NULL,
  method           text NOT NULL,
  path             text NOT NULL,
  request_hash     text NOT NULL,
  status           text NOT NULL CHECK (status IN ('in_flight', 'completed')),
  response_status  int,
  response_body    jsonb,
  locked_until     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  PRIMARY KEY (actor, key)
);
CREATE INDEX idempotency_keys_created ON idempotency_keys (created_at);
