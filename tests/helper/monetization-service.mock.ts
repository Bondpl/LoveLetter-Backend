import type { MonetizationService } from "../../src/monetization/MonetizationService";

// Only the methods that other services depend on.
export const CreateMockMonetizationService =
  (): jest.Mocked<MonetizationService> =>
    ({
      assertCanSendDrawing: jest.fn(),
      consumeDrawingQuota: jest.fn(),
      getUserQuota: jest.fn(),
    }) as unknown as jest.Mocked<MonetizationService>;
