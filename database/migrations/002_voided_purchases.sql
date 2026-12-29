-- Voided purchases: remember when Google refunded / charged back a purchase,
-- so PRO can be revoked once and never twice.
-- Idempotent: runs on every start, on both new and existing databases.
BEGIN;

ALTER TABLE purchases
    ADD COLUMN IF NOT EXISTS voided_at TIMESTAMP WITH TIME ZONE;

COMMIT;
