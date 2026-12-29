import { Pool } from "pg";

export class NotificationRepository {
  constructor(private pool: Pool) {}

  // A token belongs to one device, so it is detached from other users first.
  async saveFCMToken(userId: string, fcmToken: string): Promise<void> {
    await this.pool.query(
      `UPDATE users SET fcm_token = NULL WHERE fcm_token = $1 AND id != $2`,
      [fcmToken, userId],
    );

    await this.pool.query(`UPDATE users SET fcm_token = $2 WHERE id = $1`, [
      userId,
      fcmToken,
    ]);
  }

  async getFCMToken(userId: string): Promise<string | null> {
    const result = await this.pool.query(
      `SELECT fcm_token FROM users WHERE id = $1`,
      [userId],
    );
    return result.rows.length > 0 ? result.rows[0].fcm_token : null;
  }

  async clearFCMToken(userId: string): Promise<void> {
    await this.pool.query(`UPDATE users SET fcm_token = NULL WHERE id = $1`, [
      userId,
    ]);
  }

  async removeFCMToken(fcmToken: string): Promise<void> {
    await this.pool.query(
      "UPDATE users SET fcm_token = NULL WHERE fcm_token = $1",
      [fcmToken],
    );
  }
}
