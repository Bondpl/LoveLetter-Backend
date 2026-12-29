import { PairRow } from "../../src/types/requests";

export const DEFAULT_PAIR_ID = "pair-0001";
export const DEFAULT_USER1_ID = "user-0001";
export const DEFAULT_USER2_ID = "user-0002";
export const DEFAULT_PAIR_CODE = "123456";
const DEFAULT_PAIR_CREATED_AT = new Date("2026-05-01T00:00:00Z");

// Open pair: waiting for the second user to join.
export const CreateDefaultPairRow = (): PairRow => ({
  id: DEFAULT_PAIR_ID,
  user1_id: DEFAULT_USER1_ID,
  user2_id: null,
  pair_code: DEFAULT_PAIR_CODE,
  is_active: true,
  is_pro: false,
  created_at: DEFAULT_PAIR_CREATED_AT,
});
