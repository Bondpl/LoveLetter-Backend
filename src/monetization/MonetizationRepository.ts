import { Pool, PoolClient } from "pg";
import { withTransaction } from "../util/dataBaseConnector";

export interface ActivePairProStatus {
  pairId: string;
  isPaired: boolean;
  isPro: boolean;
  partnerId: string | null;
}

export interface RevokedPro {
  pairId: string;
  // Both members of the pair: they all lose PRO, not only the buyer.
  userIds: string[];
}

export interface UserQuotaState {
  dailyFreeUsed: number;
  adCredits: number;
  isPro: boolean;
}

export class MonetizationRepository {
  constructor(private pool: Pool) {}

  async getActivePairForUser(
    userId: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<ActivePairProStatus | null> {
    const result = await db.query(
      `SELECT id, user1_id, user2_id, is_pro
       FROM pairs
       WHERE (user1_id = $1 OR user2_id = $1) AND is_active = TRUE
       LIMIT 1`,
      [userId],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    const partnerId =
      row.user1_id === userId ? row.user2_id : row.user1_id;

    return {
      pairId: row.id,
      isPaired: Boolean(row.user2_id),
      isPro: Boolean(row.is_pro),
      partnerId: partnerId ?? null,
    };
  }

  async getUserQuotaState(
    userId: string,
    db: Pool | PoolClient = this.pool,
  ): Promise<UserQuotaState> {
    const result = await db.query(
      `SELECT
         CASE
           WHEN d.daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE
           THEN d.daily_sends_count
           ELSE 0
         END AS daily_free_used,
         d.ad_credits,
         COALESCE(p.is_pro, FALSE) AS is_pro
       FROM users u
       JOIN device_quota d ON d.device_hash = u.device_hash
       LEFT JOIN pairs p
         ON (p.user1_id = u.id OR p.user2_id = u.id) AND p.is_active = TRUE
       WHERE u.id = $1
       LIMIT 1`,
      [userId],
    );

    if (result.rows.length === 0) {
      return { dailyFreeUsed: 0, adCredits: 0, isPro: false };
    }

    const row = result.rows[0];
    return {
      dailyFreeUsed: Math.max(0, Number(row.daily_free_used) || 0),
      adCredits: Math.max(0, Number(row.ad_credits) || 0),
      isPro: Boolean(row.is_pro),
    };
  }

  async consumeOneSend(
    userId: string,
    dailyLimit: number,
    db: Pool | PoolClient = this.pool,
  ): Promise<boolean> {
    const result = await db.query(
      `UPDATE device_quota
       SET
         daily_sends_count = CASE
           WHEN (CASE WHEN daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_sends_count ELSE 0 END) < $2
           THEN (CASE WHEN daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_sends_count ELSE 0 END) + 1
           ELSE (CASE WHEN daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_sends_count ELSE 0 END)
         END,
         daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE,
         ad_credits = CASE
           WHEN (CASE WHEN daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_sends_count ELSE 0 END) < $2
           THEN ad_credits
           ELSE ad_credits - 1
         END
       WHERE device_hash = (SELECT device_hash FROM users WHERE id = $1)
         AND (
           (CASE WHEN daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_sends_count ELSE 0 END) < $2
           OR ad_credits > 0
         )
       RETURNING device_hash`,
      [userId, dailyLimit],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async grantAdReward(
    userId: string,
    amount: number,
    maxDailyRewards: number,
  ): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE device_quota
       SET
         daily_ad_rewards_count = (CASE WHEN daily_ad_rewards_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_ad_rewards_count ELSE 0 END) + $2,
         daily_ad_rewards_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE,
         ad_credits = ad_credits + $2
       WHERE device_hash = (SELECT device_hash FROM users WHERE id = $1)
         AND (CASE WHEN daily_ad_rewards_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE THEN daily_ad_rewards_count ELSE 0 END) + $2 <= $3
       RETURNING device_hash`,
      [userId, amount, maxDailyRewards],
    );

    return (result.rowCount ?? 0) > 0;
  }

  async activateProForPair(
    pairId: string,
    productId: string,
    purchaseToken: string,
    userId: string,
  ): Promise<void> {
    await withTransaction(async (tx) => {
      // One token grants PRO to one pair only: take it away from the previous
      // pair, unless that pair has another purchase of its own.
      await tx.query(
        `UPDATE pairs SET is_pro = FALSE
         WHERE id = (SELECT pair_id FROM purchases WHERE purchase_token = $1 FOR UPDATE)
           AND id <> $2
           AND NOT EXISTS (
             SELECT 1 FROM purchases
             WHERE pair_id = pairs.id AND purchase_token <> $1
               AND voided_at IS NULL
           )`,
        [purchaseToken, pairId],
      );

      await tx.query(
        `INSERT INTO purchases (purchase_token, pair_id, product_id, purchased_by_user_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (purchase_token) DO UPDATE
           SET pair_id = EXCLUDED.pair_id,
               product_id = EXCLUDED.product_id,
               purchased_by_user_id = EXCLUDED.purchased_by_user_id,
               voided_at = NULL,
               updated_at = CURRENT_TIMESTAMP`,
        [purchaseToken, pairId, productId, userId],
      );

      await tx.query(`UPDATE pairs SET is_pro = TRUE WHERE id = $1`, [pairId]);
    });
  }

  /**
   * Marks the purchase as voided and takes PRO away from its pair, unless the
   * pair still has another purchase that was not voided.
   *
   * Returns null when nothing changed: unknown token, token already voided,
   * purchase detached from any pair, or the pair keeps PRO thanks to another
   * purchase. Only a non-null result means "tell the pair".
   */
  async revokeVoidedPurchase(purchaseToken: string): Promise<RevokedPro | null> {
    return withTransaction(async (tx) => {
      const voided = await tx.query(
        `UPDATE purchases
         SET voided_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE purchase_token = $1 AND voided_at IS NULL
         RETURNING pair_id`,
        [purchaseToken],
      );
      if (voided.rows.length === 0 || !voided.rows[0].pair_id) {
        return null;
      }

      const pair = await tx.query(
        `UPDATE pairs SET is_pro = FALSE
         WHERE id = $1
           AND is_pro = TRUE
           AND NOT EXISTS (
             SELECT 1 FROM purchases
             WHERE pair_id = pairs.id AND voided_at IS NULL
           )
         RETURNING id, user1_id, user2_id`,
        [voided.rows[0].pair_id],
      );
      if (pair.rows.length === 0) {
        return null;
      }

      const { id, user1_id, user2_id } = pair.rows[0];
      return {
        pairId: id,
        userIds: [user1_id, user2_id].filter(Boolean),
      };
    });
  }
}
