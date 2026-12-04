-- Core schema: users, ledger accounts, ledger transactions and entries.
-- Works on Postgres 13 and newer (gen_random_uuid is in core since 13).

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  handle      text NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9_]{3,32}$'),
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE currencies (
  code         char(3) PRIMARY KEY,
  minor_units  smallint NOT NULL CHECK (minor_units BETWEEN 0 AND 4)
);
INSERT INTO currencies (code, minor_units) VALUES ('USD', 2), ('EUR', 2);

-- Every place money can sit is an account. User accounts are liabilities
-- (money we owe the user) and keep a cached balance that can never go
-- below zero. System accounts do not cache a balance, so they never become
-- a hot row that every top-up or payout has to lock.
CREATE TABLE accounts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  user_id         uuid REFERENCES users(id),
  kind            text NOT NULL CHECK (kind IN (
                    'wallet', 'holds', 'withdrawals_pending',
                    'settlement_cash', 'merchant_payable')),
  currency        char(3) NOT NULL REFERENCES currencies(code),
  normal_side     text NOT NULL CHECK (normal_side IN ('debit', 'credit')),
  tracks_balance  boolean NOT NULL,
  balance         bigint NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_balance_nonnegative CHECK (balance >= 0),
  CONSTRAINT accounts_untracked_zero CHECK (tracks_balance OR balance = 0),
  CONSTRAINT accounts_user_kind CHECK (
    (user_id IS NOT NULL) = (kind IN ('wallet', 'holds', 'withdrawals_pending'))),
  UNIQUE (id, currency)
);
CREATE UNIQUE INDEX accounts_user_kind_currency ON accounts (user_id, kind, currency)
  WHERE user_id IS NOT NULL;

CREATE TABLE ledger_transactions (
  id           bigserial PRIMARY KEY,
  type         text NOT NULL CHECK (type IN (
                 'topup', 'transfer', 'hold_authorize', 'hold_capture', 'hold_release',
                 'withdrawal_request', 'withdrawal_pay', 'withdrawal_reject')),
  description  text NOT NULL,
  reference    text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Entries carry the currency so the composite foreign key guarantees an
-- entry can only touch an account of the same currency.
CREATE TABLE ledger_entries (
  id              bigserial PRIMARY KEY,
  transaction_id  bigint NOT NULL REFERENCES ledger_transactions(id),
  account_id      uuid NOT NULL,
  currency        char(3) NOT NULL,
  direction       text NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount          bigint NOT NULL CHECK (amount > 0),
  balance_after   bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, currency) REFERENCES accounts(id, currency)
);
CREATE INDEX ledger_entries_account ON ledger_entries (account_id, id);
CREATE INDEX ledger_entries_transaction ON ledger_entries (transaction_id);

-- Apply each entry to the cached balance of its account. The UPDATE takes a
-- row lock and fires accounts_balance_nonnegative, so an overdraft fails
-- inside the database even if application code forgot to check.
CREATE FUNCTION ledger_apply_entry() RETURNS trigger AS $$
BEGIN
  UPDATE accounts
     SET balance = balance + CASE WHEN normal_side = NEW.direction THEN NEW.amount ELSE -NEW.amount END
   WHERE id = NEW.account_id AND tracks_balance
  RETURNING balance INTO NEW.balance_after;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_apply
  BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_apply_entry();

-- Debits must equal credits per transaction and currency. The trigger is
-- deferred, so it runs at COMMIT after all entries of the transaction exist.
CREATE FUNCTION ledger_check_balanced() RETURNS trigger AS $$
DECLARE
  bad record;
BEGIN
  SELECT currency,
         sum(CASE WHEN direction = 'debit' THEN amount ELSE 0 END) AS debits,
         sum(CASE WHEN direction = 'credit' THEN amount ELSE 0 END) AS credits
    INTO bad
    FROM ledger_entries
   WHERE transaction_id = NEW.transaction_id
   GROUP BY currency
  HAVING sum(CASE WHEN direction = 'debit' THEN amount ELSE -amount END) <> 0
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'ledger transaction % is unbalanced in %: debits %, credits %',
      NEW.transaction_id, bad.currency, bad.debits, bad.credits
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ledger_balanced';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_balanced();

-- The ledger is append only. Corrections are new reversing transactions.
CREATE FUNCTION ledger_forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append only (% blocked)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_change();
CREATE TRIGGER ledger_entries_no_truncate
  BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_change();
CREATE TRIGGER ledger_transactions_immutable
  BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_forbid_change();
CREATE TRIGGER ledger_transactions_no_truncate
  BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_forbid_change();

-- System accounts, one per currency.
INSERT INTO accounts (code, kind, currency, normal_side, tracks_balance)
SELECT 'system:settlement_cash:' || code, 'settlement_cash', code, 'debit', false FROM currencies
UNION ALL
SELECT 'system:merchant_payable:' || code, 'merchant_payable', code, 'credit', false FROM currencies;
