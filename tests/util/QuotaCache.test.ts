jest.mock("ioredis", () => ({
  __esModule: true,
  default: jest.fn(() => ({ on: jest.fn(), call: jest.fn() })),
}));
jest.mock("express-rate-limit", () => ({
  __esModule: true,
  default: jest.fn(() => jest.fn()),
}));
jest.mock("rate-limit-redis", () => ({
  __esModule: true,
  default: jest.fn(),
}));

import { QuotaCache } from "../../src/util/redisClient";
import { AsRedis, CreateMockRedis, MockRedis } from "../helper/redis.mock";

const FROZEN_NOW_MS = new Date("2026-05-01T10:30:00Z").getTime();
const USER_ID = "user-0001";
const COOLDOWN_SEC = 20;
const TRANSACTION_ID = "transaction-0001";
const SSV_TRANSACTION_TTL_SECONDS = 24 * 60 * 60;

describe("QuotaCache", () => {
  let cache: QuotaCache;
  let mockRedis: MockRedis;

  beforeEach(() => {
    jest.resetAllMocks();

    mockRedis = CreateMockRedis();
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.del.mockResolvedValue(1);

    cache = new QuotaCache(AsRedis(mockRedis));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("getNextUtcMidnightIso", () => {
    test.each([
      ["2026-05-01T10:30:00Z", "2026-05-02T00:00:00.000Z"],
      ["2026-05-01T00:00:00Z", "2026-05-02T00:00:00.000Z"],
      ["2026-05-01T23:59:59Z", "2026-05-02T00:00:00.000Z"],
      ["2026-05-31T12:00:00Z", "2026-06-01T00:00:00.000Z"],
      ["2026-12-31T12:00:00Z", "2027-01-01T00:00:00.000Z"],
    ])(
      "When the time is %s then the next UTC midnight is %s",
      (now, expectedMidnight) => {
        // Arrange
        const date = new Date(now);

        // Act
        const result = cache.getNextUtcMidnightIso(date);

        // Assert
        expect(result).toStrictEqual(expectedMidnight);
      },
    );

    test("When no time is given then the current time is used", () => {
      // Arrange
      jest.useFakeTimers({ now: FROZEN_NOW_MS });

      // Act
      const result = cache.getNextUtcMidnightIso();

      // Assert
      expect(result).toStrictEqual("2026-05-02T00:00:00.000Z");
    });
  });

  describe("claimAdCooldown", () => {
    test("When the cooldown is free then it is claimed", async () => {
      // Arrange
      mockRedis.set.mockResolvedValue("OK");

      // Act
      const result = await cache.claimAdCooldown(USER_ID, COOLDOWN_SEC);

      // Assert
      expect(result).toStrictEqual(true);
    });

    test("When the cooldown is already active then it is not claimed", async () => {
      // Arrange
      mockRedis.set.mockResolvedValue(null);

      // Act
      const result = await cache.claimAdCooldown(USER_ID, COOLDOWN_SEC);

      // Assert
      expect(result).toStrictEqual(false);
    });

    test("When the cooldown is claimed then a key that expires and cannot overwrite is set", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await cache.claimAdCooldown(USER_ID, COOLDOWN_SEC);

      // Assert
      expect(mockRedis.set).toHaveBeenCalledWith(
        `quota:ad_cooldown:${USER_ID}`,
        "1",
        "EX",
        COOLDOWN_SEC,
        "NX",
      );
    });

    test.each([[0], [-5]])(
      "When the cooldown is %i seconds then it is always claimed without using the store",
      async (cooldownSec) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await cache.claimAdCooldown(USER_ID, cooldownSec);

        // Assert
        expect(result).toStrictEqual(true);
        expect(mockRedis.set).not.toHaveBeenCalled();
      },
    );
  });

  describe("releaseAdCooldown", () => {
    test("When the cooldown is released then its key is deleted", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await cache.releaseAdCooldown(USER_ID);

      // Assert
      expect(mockRedis.del).toHaveBeenCalledWith(`quota:ad_cooldown:${USER_ID}`);
    });
  });

  describe("releaseSsvTransaction", () => {
    test("When the transaction is released then its key is deleted", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await cache.releaseSsvTransaction(TRANSACTION_ID);

      // Assert
      expect(mockRedis.del).toHaveBeenCalledWith(
        `quota:ssv_tx:${TRANSACTION_ID}`,
      );
    });
  });

  describe("claimSsvTransaction", () => {
    test("When the transaction is new then it is claimed", async () => {
      // Arrange
      mockRedis.set.mockResolvedValue("OK");

      // Act
      const result = await cache.claimSsvTransaction(TRANSACTION_ID);

      // Assert
      expect(result).toStrictEqual(true);
    });

    test("When the transaction was already claimed then it is not claimed again", async () => {
      // Arrange
      mockRedis.set.mockResolvedValue(null);

      // Act
      const result = await cache.claimSsvTransaction(TRANSACTION_ID);

      // Assert
      expect(result).toStrictEqual(false);
    });

    test("When the transaction is claimed then a key that expires after a day and cannot overwrite is set", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await cache.claimSsvTransaction(TRANSACTION_ID);

      // Assert
      expect(mockRedis.set).toHaveBeenCalledWith(
        `quota:ssv_tx:${TRANSACTION_ID}`,
        "1",
        "EX",
        SSV_TRANSACTION_TTL_SECONDS,
        "NX",
      );
    });
  });
});
