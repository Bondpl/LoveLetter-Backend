jest.mock("ioredis", () => ({
  __esModule: true,
  default: jest.fn(() => ({ on: jest.fn(), call: jest.fn() })),
}));
// The limiter factory returns its own options, so the tests can inspect them.
jest.mock("express-rate-limit", () => ({
  __esModule: true,
  default: jest.fn((options: unknown) => options),
}));
jest.mock("rate-limit-redis", () => ({
  __esModule: true,
  default: jest.fn((options: unknown) => options),
}));

import { config } from "../../src/config";
import {
  adRewardLimiter,
  authLimiter,
  drawingLimiter,
  globalLimiter,
  purchaseLimiter,
  ssvLimiter,
  userLimiter,
} from "../../src/util/redisClient";

interface LimiterOptions {
  windowMs: number;
  max: number;
  keyGenerator?: (req: unknown) => string;
  skip?: (req: unknown) => boolean;
  store: { prefix: string };
}

const asOptions = (limiter: unknown): LimiterOptions =>
  limiter as LimiterOptions;

const USER_ID = "user-0001";

describe("rate limiters", () => {
  const limiters = {
    auth: authLimiter,
    drawing: drawingLimiter,
    adReward: adRewardLimiter,
    global: globalLimiter,
    user: userLimiter,
    purchase: purchaseLimiter,
    ssv: ssvLimiter,
  };

  test("When limiters are created then each one stores its counters under a different prefix", () => {
    // Arrange
    const prefixes = Object.values(limiters).map(
      (limiter) => asOptions(limiter).store.prefix,
    );

    // Act
    const uniquePrefixes = new Set(prefixes);

    // Assert
    expect(uniquePrefixes.size).toStrictEqual(prefixes.length);
  });

  test.each([
    ["global", globalLimiter, "globalMax", "globalWindowMs"],
    ["user", userLimiter, "userMax", "userWindowMs"],
    ["purchase", purchaseLimiter, "purchaseMax", "purchaseWindowMs"],
    ["ssv", ssvLimiter, "ssvMax", "ssvWindowMs"],
  ] as const)(
    "When the %s limiter is created then it uses the limits from the config",
    (_name, limiter, maxKey, windowKey) => {
      // Arrange
      const options = asOptions(limiter);

      // Act
      const { max, windowMs } = options;

      // Assert
      expect({ max, windowMs }).toStrictEqual({
        max: config.rateLimits[maxKey],
        windowMs: config.rateLimits[windowKey],
      });
    },
  );

  test.each([
    ["user", userLimiter],
    ["purchase", purchaseLimiter],
  ])(
    "When a request reaches the %s limiter then it is counted per user id",
    (_name, limiter) => {
      // Arrange
      const options = asOptions(limiter);

      // Act
      const key = options.keyGenerator!({ userId: USER_ID });

      // Assert
      expect(key).toStrictEqual(USER_ID);
    },
  );

  test.each([
    ["global", globalLimiter],
    ["ssv", ssvLimiter],
  ])(
    "When the %s limiter is created then it is counted per IP (default key)",
    (_name, limiter) => {
      // Arrange
      const options = asOptions(limiter);

      // Act
      const keyGenerator = options.keyGenerator;

      // Assert
      expect(keyGenerator).toBeUndefined();
    },
  );

  test("When the request targets /health then the global limiter skips it", () => {
    // Arrange
    const options = asOptions(globalLimiter);

    // Act
    const skipped = options.skip!({ path: "/health" });

    // Assert
    expect(skipped).toStrictEqual(true);
  });

  test("When the request targets an api route then the global limiter does not skip it", () => {
    // Arrange
    const options = asOptions(globalLimiter);

    // Act
    const skipped = options.skip!({ path: "/api/drawings" });

    // Assert
    expect(skipped).toStrictEqual(false);
  });
});
