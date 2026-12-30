import { pool } from "../../src/util/dataBaseConnector";
import { redisClient } from "../../src/util/redisClient";

export { pool, redisClient };

export async function resetState(): Promise<void> {
  await pool.query("TRUNCATE users, pairs, drawings, purchases, device_quota CASCADE");
  await redisClient.flushdb();
}

export async function closeConnections(): Promise<void> {
  await pool.end();
  await redisClient.quit();
}

export async function insertUser(
  overrides: { createdHoursAgo?: number } = {},
): Promise<string> {
  const result = await pool.query(
    `WITH quota AS (
       INSERT INTO device_quota (device_hash) VALUES (gen_random_uuid()::text)
       RETURNING device_hash
     )
     INSERT INTO users (public_key, device_hash, created_at)
     SELECT 'public-key', device_hash, NOW() - make_interval(hours => $1) FROM quota
     RETURNING id`,
    [overrides.createdHoursAgo ?? 0],
  );
  return result.rows[0].id;
}

export async function insertPair(
  user1Id: string,
  user2Id: string | null,
  overrides: {
    createdHoursAgo?: number;
    pairCode?: string;
    isActive?: boolean;
  } = {},
): Promise<string> {
  const result = await pool.query(
    `INSERT INTO pairs (user1_id, user2_id, pair_code, is_active, created_at)
     VALUES ($1, $2, $3, $4, NOW() - make_interval(hours => $5))
     RETURNING id`,
    [
      user1Id,
      user2Id,
      overrides.pairCode ?? null,
      overrides.isActive ?? true,
      overrides.createdHoursAgo ?? 0,
    ],
  );
  return result.rows[0].id;
}

export async function getUser(userId: string) {
  const result = await pool.query("SELECT * FROM users WHERE id = $1", [userId]);
  return result.rows[0];
}

export async function getQuota(userId: string) {
  const result = await pool.query(
    "SELECT d.* FROM device_quota d JOIN users u USING (device_hash) WHERE u.id = $1",
    [userId],
  );
  return result.rows[0];
}

export async function isPro(pairId: string): Promise<boolean> {
  const result = await pool.query("SELECT is_pro FROM pairs WHERE id = $1", [
    pairId,
  ]);
  return result.rows[0].is_pro;
}

export async function selectIds(
  table: "users" | "pairs" | "drawings",
): Promise<unknown[]> {
  const result = await pool.query(`SELECT id FROM ${table}`);
  return result.rows.map((row) => row.id);
}
