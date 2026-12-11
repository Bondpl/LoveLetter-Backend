import type { TokenCache } from "../../src/util/redisClient";

export const CreateMockTokenCache = (): jest.Mocked<TokenCache> =>
  ({
    getTokenVersion: jest.fn(),
    setTokenVersion: jest.fn(),
    clearTokenVersion: jest.fn(),
  }) as unknown as jest.Mocked<TokenCache>;
