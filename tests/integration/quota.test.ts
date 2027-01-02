import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import { MonetizationService } from "../../src/monetization/MonetizationService";
import { ErrorCode } from "../../src/util/appError";
import { withTransaction } from "../../src/util/dataBaseConnector";
import { QuotaCache } from "../../src/util/redisClient";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import {
  closeConnections,
  getQuota,
  insertPair,
  insertUser,
  pool,
  redisClient,
  resetState,
} from "./db";

const repository = new MonetizationRepository(pool);
const service = new MonetizationService(
  repository,
  new QuotaCache(redisClient),
  CreateMockNotificationService(),
);

// Same way DrawingService consumes the quota
const send = (userId: string) =>
  withTransaction((tx) => service.consumeDrawingQuota(userId, tx));

describe("drawing quota", () => {
  let userId: string;

  beforeEach(async () => {
    await resetState();
    userId = await insertUser();
    await insertPair(userId, await insertUser());
  });

  afterAll(closeConnections);

  test("When sends race for the free limit then only the limit succeeds", async () => {
    // Arrange
    // (free limit is 2)

    // Act
    const results = await Promise.allSettled([1, 2, 3, 4, 5].map(() => send(userId)));

    // Assert
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await getQuota(userId)).daily_sends_count).toStrictEqual(2);
  });

  test("When the free limit is used up then an ad credit pays for the send", async () => {
    // Arrange
    await send(userId);
    await send(userId);
    await repository.grantAdReward(userId, 1, 3);

    // Act
    await send(userId);
    const error = await send(userId).catch((e) => e);

    // Assert
    expect(error.code).toStrictEqual(ErrorCode.QUOTA_EXCEEDED);
    expect((await getQuota(userId)).ad_credits).toStrictEqual(0);
  });

  test("When the last send was yesterday then the free limit is available again", async () => {
    // Arrange
    await pool.query(
      `UPDATE device_quota SET daily_sends_count = 2,
         daily_sends_date = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::DATE - 1
       WHERE device_hash = (SELECT device_hash FROM users WHERE id = $1)`,
      [userId],
    );

    // Act
    await send(userId);

    // Assert
    expect((await getQuota(userId)).daily_sends_count).toStrictEqual(1);
  });

  test("When ad rewards race for the daily limit then only the limit is granted", async () => {
    // Arrange
    // (daily reward limit is 3)

    // Act
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map(() => repository.grantAdReward(userId, 1, 3)),
    );

    // Assert
    expect(results.filter(Boolean)).toHaveLength(3);
    expect((await getQuota(userId)).ad_credits).toStrictEqual(3);
  });
});
