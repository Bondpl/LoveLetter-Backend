import { QuotaStatus } from "../../src/types/requests";

const DEFAULT_FREE_DAILY_LIMIT = 2;
const DEFAULT_NEXT_RESET_AT = "2026-05-02T00:00:00.000Z";

export const CreateDefaultQuotaStatus = (): QuotaStatus => ({
  isPro: false,
  dailyFreeLimit: DEFAULT_FREE_DAILY_LIMIT,
  dailyFreeUsed: 0,
  freeRemaining: DEFAULT_FREE_DAILY_LIMIT,
  adCredits: 0,
  canSend: true,
  nextFreeResetAt: DEFAULT_NEXT_RESET_AT,
});
