-- Daily limits belong to the phone, not to the account: pairing again creates a
-- new user, which must not reset them. Rows outlive their users on purpose.
-- Idempotent: runs on every start, on both new and existing databases.
BEGIN;

CREATE TABLE IF NOT EXISTS device_quota (
    device_hash TEXT PRIMARY KEY,
    daily_sends_count INT DEFAULT 0 NOT NULL,
    daily_sends_date DATE DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE NOT NULL,
    ad_credits INT DEFAULT 0 NOT NULL,
    daily_ad_rewards_count INT DEFAULT 0 NOT NULL,
    daily_ad_rewards_date DATE DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE NOT NULL
);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS device_hash TEXT REFERENCES device_quota(device_hash);

ALTER TABLE users
    DROP COLUMN IF EXISTS daily_sends_count,
    DROP COLUMN IF EXISTS daily_sends_date,
    DROP COLUMN IF EXISTS ad_credits,
    DROP COLUMN IF EXISTS daily_ad_rewards_count,
    DROP COLUMN IF EXISTS daily_ad_rewards_date;

COMMIT;
