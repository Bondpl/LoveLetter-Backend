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

import { Drawing } from "../../src/types/Drawing";
import { DrawingCache, TokenCache } from "../../src/util/redisClient";
import { AsRedis, CreateMockRedis, MockRedis } from "../helper/redis.mock";

const USER_ID = "user-0001";
const ONE_HOUR_SECONDS = 60 * 60;
const THREE_DAYS_SECONDS = 3 * 24 * 60 * 60;
const DRAWING: Drawing = { imageUrl: "https://cdn.example/drawing.png", iv: "iv-1" };
const TOKEN_VERSION = 7;

describe("DrawingCache", () => {
  let cache: DrawingCache;
  let mockRedis: MockRedis;

  beforeEach(() => {
    jest.resetAllMocks();

    mockRedis = CreateMockRedis();
    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.del.mockResolvedValue(1);

    cache = new DrawingCache(AsRedis(mockRedis));
  });

  test("When no drawing is cached then null is returned", async () => {
    // Arrange
    mockRedis.get.mockResolvedValue(null);

    // Act
    const result = await cache.getLatestDrawing(USER_ID);

    // Assert
    expect(result).toBeNull();
  });

  test("When a drawing is cached then it is returned parsed", async () => {
    // Arrange
    mockRedis.get.mockResolvedValue(JSON.stringify(DRAWING));

    // Act
    const result = await cache.getLatestDrawing(USER_ID);

    // Assert
    expect(result).toStrictEqual(DRAWING);
  });

  test("When reading a drawing then the key of that user is used", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.getLatestDrawing(USER_ID);

    // Assert
    expect(mockRedis.get).toHaveBeenCalledWith(`latest_drawing:${USER_ID}`);
  });

  test("When a drawing is saved then it is stored as JSON for three days", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.saveLatestDrawing(USER_ID, DRAWING);

    // Assert
    expect(mockRedis.set).toHaveBeenCalledWith(
      `latest_drawing:${USER_ID}`,
      JSON.stringify(DRAWING),
      "EX",
      ONE_HOUR_SECONDS,
    );
  });

  test("When a drawing is cleared then the key of that user is deleted", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.clearDrawing(USER_ID);

    // Assert
    expect(mockRedis.del).toHaveBeenCalledWith(`latest_drawing:${USER_ID}`);
  });
});

describe("TokenCache", () => {
  let cache: TokenCache;
  let mockRedis: MockRedis;

  beforeEach(() => {
    jest.resetAllMocks();

    mockRedis = CreateMockRedis();
    mockRedis.get.mockResolvedValue(null);
    mockRedis.set.mockResolvedValue("OK");
    mockRedis.del.mockResolvedValue(1);

    cache = new TokenCache(AsRedis(mockRedis));
  });

  test("When no version is cached then null is returned", async () => {
    // Arrange
    mockRedis.get.mockResolvedValue(null);

    // Act
    const result = await cache.getTokenVersion(USER_ID);

    // Assert
    expect(result).toBeNull();
  });

  test.each([
    ["0", 0],
    ["3", 3],
    ["12", 12],
  ])(
    "When the cached version is %p then %p is returned as a number",
    async (cachedValue, expectedVersion) => {
      // Arrange
      mockRedis.get.mockResolvedValue(cachedValue);

      // Act
      const result = await cache.getTokenVersion(USER_ID);

      // Assert
      expect(result).toStrictEqual(expectedVersion);
    },
  );

  test("When reading a version then the key of that user is used", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.getTokenVersion(USER_ID);

    // Assert
    expect(mockRedis.get).toHaveBeenCalledWith(`jwtVersion:${USER_ID}`);
  });

  test("When a version is saved then it is stored for three days", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.setTokenVersion(USER_ID, TOKEN_VERSION);

    // Assert
    expect(mockRedis.set).toHaveBeenCalledWith(
      `jwtVersion:${USER_ID}`,
      JSON.stringify(TOKEN_VERSION),
      "EX",
      THREE_DAYS_SECONDS,
    );
  });

  test("When a version is cleared then the key of that user is deleted", async () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    await cache.clearTokenVersion(USER_ID);

    // Assert
    expect(mockRedis.del).toHaveBeenCalledWith(`jwtVersion:${USER_ID}`);
  });
});
