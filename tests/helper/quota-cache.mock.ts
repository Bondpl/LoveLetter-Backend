import type { QuotaCache } from "../../src/util/redisClient";

export const CreateMockQuotaCache = (): jest.Mocked<QuotaCache> =>
  ({
    getNextUtcMidnightIso: jest.fn(),
    claimAdCooldown: jest.fn(),
    releaseAdCooldown: jest.fn(),
    claimSsvTransaction: jest.fn(),
    releaseSsvTransaction: jest.fn(),
  }) as unknown as jest.Mocked<QuotaCache>;
