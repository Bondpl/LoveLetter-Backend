-- Monetization & quotas: daily send limits, ad rewards, Pro pairs, purchases.
-- Idempotent: runs on every start, on both new and existing databases.
BEGIN;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS daily_sends_count INT DEFAULT 0 NOT NULL,
    ADD COLUMN IF NOT EXISTS daily_sends_date DATE DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE NOT NULL,
    ADD COLUMN IF NOT EXISTS ad_credits INT DEFAULT 0 NOT NULL,
    ADD COLUMN IF NOT EXISTS daily_ad_rewards_count INT DEFAULT 0 NOT NULL,
    ADD COLUMN IF NOT EXISTS daily_ad_rewards_date DATE DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE NOT NULL;

ALTER TABLE pairs
    ADD COLUMN IF NOT EXISTS is_pro BOOLEAN DEFAULT FALSE NOT NULL;

CREATE TABLE IF NOT EXISTS purchases (
    purchase_token TEXT PRIMARY KEY,
    pair_id UUID REFERENCES pairs(id) ON DELETE SET NULL,
    product_id TEXT NOT NULL,
    purchased_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_purchases_pair_id ON purchases(pair_id);

COMMIT;
