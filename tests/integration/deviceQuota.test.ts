import { createHash } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { AuthRepository } from "../../src/auth/AuthRepository";
import { AuthService } from "../../src/auth/AuthService";
import { CleanupService } from "../../src/cleanup/CleanupService";
import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import { MonetizationService } from "../../src/monetization/MonetizationService";
import { ErrorCode } from "../../src/util/appError";
import { withTransaction } from "../../src/util/dataBaseConnector";
import { QuotaCache, TokenCache } from "../../src/util/redisClient";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import {
  closeConnections,
  getQuota,
  getUser,
  pool,
  redisClient,
  resetState,
  selectIds,
} from "./db";

const auth = new AuthService(
  new AuthRepository(pool),
  new TokenCache(redisClient),
  CreateMockNotificationService(),
);
const repository = new MonetizationRepository(pool);
const monetization = new MonetizationService(
  repository,
  new QuotaCache(redisClient),
  CreateMockNotificationService(),
);
const cleanup = new CleanupService(pool, { send: jest.fn() } as unknown as S3Client);

const send = (userId: string) =>
  withTransaction((tx) => monetization.consumeDrawingQuota(userId, tx));

const newAccount = async (deviceId: string): Promise<string> =>
  (await auth.createAnonymousUser("public-key", deviceId)).userId;

async function deviceHashes(): Promise<string[]> {
  const result = await pool.query("SELECT device_hash FROM device_quota");
  return result.rows.map((row) => row.device_hash);
}

describe("quota of a device", () => {
  beforeEach(async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    await resetState();
  });

  afterAll(closeConnections);

  test("When an account is created then only the hash of the device id is stored", async () => {
    // Arrange
    const hash = createHash("sha256").update("phone").digest("hex");

    // Act
    const userId = await newAccount("phone");

    // Assert
    expect((await getUser(userId)).device_hash).toStrictEqual(hash);
    expect(await deviceHashes()).toStrictEqual([hash]);
  });

  test("When the same phone creates a new account then the used sends stay used", async () => {
    // Arrange
    const first = await newAccount("phone");
    await send(first);
    await send(first);

    // Act
    const second = await newAccount("phone");

    // Assert
    expect(await monetization.getUserQuota(second)).toMatchObject({
      dailyFreeUsed: 2,
      freeRemaining: 0,
      canSend: false,
    });
    await expect(send(second)).rejects.toMatchObject({
      code: ErrorCode.QUOTA_EXCEEDED,
    });
    expect(await deviceHashes()).toHaveLength(1);
  });

  test("When another phone creates an account then it has its own limit", async () => {
    // Arrange
    const first = await newAccount("phone");
    await send(first);
    await send(first);

    // Act
    const other = await newAccount("other-phone");

    // Assert
    expect((await monetization.getUserQuota(other)).freeRemaining).toStrictEqual(2);
  });

  test("When a partner joins with a phone seen before then the used sends stay used", async () => {
    // Arrange
    const before = await newAccount("phone");
    await send(before);
    const { pairCode } = await auth.createAnonymousUser("public-key", "owner-phone");

    // Act
    const { userId } = await auth.joinPairWithCode(pairCode, "public-key", "phone");

    // Assert
    expect((await monetization.getUserQuota(userId)).dailyFreeUsed).toStrictEqual(1);
  });

  test("When the same phone creates a new account then the ad credits are still there", async () => {
    // Arrange
    const first = await newAccount("phone");
    await repository.grantAdReward(first, 1, 3);

    // Act
    const second = await newAccount("phone");

    // Assert
    expect((await monetization.getUserQuota(second)).adCredits).toStrictEqual(1);
  });

  test("When the daily ad limit is reached then a new account gets no more rewards", async () => {
    // Arrange
    const first = await newAccount("phone");
    await repository.grantAdReward(first, 3, 3);
    const second = await newAccount("phone");

    // Act
    const granted = await repository.grantAdReward(second, 1, 3);

    // Assert
    expect(granted).toStrictEqual(false);
    expect((await getQuota(second)).ad_credits).toStrictEqual(3);
  });

  test("When two accounts of one phone send at once then they share the limit", async () => {
    // Arrange
    const first = await newAccount("phone");
    const second = await newAccount("phone");

    // Act
    const results = await Promise.allSettled(
      [first, second, first, second, first].map(send),
    );

    // Assert
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect((await getQuota(first)).daily_sends_count).toStrictEqual(2);
  });

  test("When cleanup deletes the old account then the limit still applies to the phone", async () => {
    // Arrange
    const first = await newAccount("phone");
    await send(first);
    await send(first);
    await auth.leavePair(first);
    await pool.query("UPDATE users SET created_at = NOW() - INTERVAL '2 days'");
    await pool.query("UPDATE pairs SET created_at = NOW() - INTERVAL '2 days'");

    // Act
    await cleanup.runCleanup();
    const usersAfterCleanup = await selectIds("users");
    const second = await newAccount("phone");

    // Assert
    expect(usersAfterCleanup).toStrictEqual([]);
    expect((await monetization.getUserQuota(second)).freeRemaining).toStrictEqual(0);
  });
});
