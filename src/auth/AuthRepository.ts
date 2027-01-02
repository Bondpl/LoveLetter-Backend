import { Pool, PoolClient } from "pg";
import { PairRow } from "../types/requests";
import { AppError, ErrorCode } from "../util/appError";

export class AuthRepository {
  private pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  async createUser(
    publicKey: string,
    deviceHash: string,
    client?: PoolClient,
  ): Promise<string> {
    const executor = client ?? this.pool;
    const result = await executor.query(
      // A phone seen before keeps its quota row, with everything used so far
      `WITH quota AS (
         INSERT INTO device_quota (device_hash) VALUES ($2) ON CONFLICT DO NOTHING
       )
       INSERT INTO users (public_key, device_hash) VALUES ($1, $2) RETURNING id`,
      [publicKey, deviceHash],
    );
    return result.rows[0].id;
  }

  async createPair(
    user1Id: string,
    pairCode: string,
    client?: PoolClient,
  ): Promise<string> {
    const executor = client ?? this.pool;
    const result = await executor.query(
      `INSERT INTO pairs (user1_id, pair_code) VALUES ($1, $2) RETURNING id`,
      [user1Id, pairCode],
    );
    return result.rows[0].id;
  }

  async cleanupExpiredPairs(client?: PoolClient): Promise<number> {
    const executor = client ?? this.pool;
    const result = await executor.query(
      `UPDATE pairs 
       SET pair_code = NULL, is_active = FALSE 
       WHERE user2_id IS NULL 
         AND pair_code IS NOT NULL 
         AND created_at < NOW() - INTERVAL '10 minutes'`,
    );
    return result.rowCount ?? 0;
  }

  async findPairByCode(pairCode: string): Promise<PairRow | null> {
    const result = await this.pool.query(
      `SELECT * FROM pairs 
       WHERE pair_code = $1 
         AND is_active = TRUE 
         AND user2_id IS NULL 
         AND created_at >= NOW() - INTERVAL '10 minutes'`,
      [pairCode],
    );
    return result.rows.length > 0 ? result.rows[0] : null;
  }

  async joinPair(
    pairId: string,
    user2Id: string,
    client?: PoolClient,
  ): Promise<boolean> {
    const executor = client ?? this.pool;
    const result = await executor.query(
      `UPDATE pairs SET pair_code = NULL, user2_id = $2 WHERE id = $1 AND user2_id IS NULL`,
      [pairId, user2Id],
    );
    return result.rowCount !== null && result.rowCount > 0;
  }

  async findPairByUserId(userId: string): Promise<PairRow | null> {
    const result = await this.pool.query(
      `SELECT * FROM pairs WHERE (user1_id = $1 OR user2_id = $1) AND is_active = TRUE LIMIT 1`,
      [userId],
    );
    return result.rows.length > 0 ? result.rows[0] : null;
  }

  async leavePair(
    userId: string,
  ): Promise<{ partnerId: string | null; pairId: string | null }> {
    const result = await this.pool.query(
      `UPDATE pairs 
       SET is_active = FALSE, pair_code = NULL 
       WHERE (user1_id = $1 OR user2_id = $1) AND is_active = TRUE 
       RETURNING id, user1_id, user2_id`,
      [userId],
    );

    if (result.rows.length === 0) {
      return { partnerId: null, pairId: null };
    }

    const { id, user1_id, user2_id } = result.rows[0];
    const partnerId = user1_id === userId ? user2_id : user1_id;
    return { partnerId: partnerId ?? null, pairId: id };
  }

  async getTokenVersion(userId: string): Promise<number> {
    const result = await this.pool.query(
      "SELECT token_version FROM users WHERE id = $1",
      [userId],
    );

    if (result.rows.length === 0) {
      throw new AppError(
        ErrorCode.TOKEN_REVOKED,
        "Token has been revoked or user doesn't exist",
        401,
      );
    }

    return result.rows[0].token_version;
  }

  async incrementTokenVersion(
    userId: string,
    client?: PoolClient,
  ): Promise<number> {
    const executor = client ?? this.pool;
    const result = await executor.query(
      "UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version",
      [userId],
    );

    return result.rows.length > 0 ? result.rows[0].token_version : 0;
  }

  async getUserPublicKey(userId: string): Promise<string> {
    const result = await this.pool.query(
      `SELECT public_key FROM users WHERE id = $1`,
      [userId],
    );
    return result.rows[0].public_key;
  }
}
