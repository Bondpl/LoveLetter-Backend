export interface GetNewDrawingRequest {
  userId: string;
}

export interface SaveDrawingInput {
  senderId: string;
  drawingBuffer: Buffer;
  partnerUserId: string;
}

export interface SaveFcmTokenInput {
  userId: string;
  token: string;
}

export interface PairRow {
  id: string;
  user1_id: string | null;
  user2_id: string | null;
  pair_code: string;
  is_active: boolean;
  is_pro: boolean;
  created_at: Date;
}

export interface QuotaStatus {
  isPro: boolean;
  dailyFreeLimit: number;
  dailyFreeUsed: number;
  freeRemaining: number;
  adCredits: number;
  canSend: boolean;
  nextFreeResetAt: string;
}

export interface VerifyPurchaseResponse {
  isPro: boolean;
  productId: string;
  pairId: string;
}

export interface AnonymousAuthResponse {
  token: string;
  pairCode: string;
  userId: string;
}

export interface JoinPairResponse {
  token: string;
  pairId: string;
  userId: string;
  partnerPublicKey: string;
}
