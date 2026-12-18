const isProduction = process.env.NODE_ENV === "prod" || process.env.NODE_ENV === "production";

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export const config = {
  isProduction,
  rateLimits: {
    // Auth endpoints (/api/auth/anonymous, /api/pairs/join)
    // Prod: 6 req/min
    // Dev: 60 req/min
    authMax: isProduction ? 6 : 60,
    authWindowMs: 60 * 1000, // 1 minute

    // Drawing upload requests
    // Prod: 3 req/min
    // Dev: 30 req/min
    drawingMax: isProduction ? 3 : 30,
    drawingWindowMs: 60 * 1000, // 1 minute

    // Ad reward requests (/api/ads/reward)
    adRewardMax: isProduction ? 10 : 60,
    adRewardWindowMs: 15 * 60 * 1000, // 15 minutes
  },
  monetization: {
    freeDailyDrawingLimit: parseIntEnv("FREE_DAILY_DRAWING_LIMIT", 2),
    adRewardCooldownSec: parseIntEnv("AD_REWARD_COOLDOWN_SEC", 20),
    maxDailyAdRewards: parseIntEnv("MAX_DAILY_AD_REWARDS", 30),
    admobSsvOnly: process.env.ADMOB_SSV_ONLY === "true",
    proProductId: process.env.GOOGLE_PLAY_PRO_PRODUCT_ID || "loveletter_pro_lifetime",
    googlePlayPackageName: process.env.GOOGLE_PLAY_PACKAGE_NAME || "",
    googlePlayServiceAccountJson: process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON || "",
    devAllowUnverifiedPurchases:
      !isProduction && process.env.DEV_ALLOW_UNVERIFIED_PURCHASES === "true",
  },
};
