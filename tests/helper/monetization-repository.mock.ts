import type { MonetizationRepository } from "../../src/monetization/MonetizationRepository";

export const CreateMockMonetizationRepository =
  (): jest.Mocked<MonetizationRepository> =>
    ({
      getActivePairForUser: jest.fn(),
      getUserQuotaState: jest.fn(),
      consumeOneSend: jest.fn(),
      grantAdReward: jest.fn(),
      activateProForPair: jest.fn(),
      revokeVoidedPurchase: jest.fn(),
    }) as unknown as jest.Mocked<MonetizationRepository>;
