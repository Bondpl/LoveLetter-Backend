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
    // Prod: 10 req/min
    // Dev: 30 req/min
    drawingMax: isProduction ? 10 : 30,
    drawingWindowMs: 60 * 1000, // 1 minute

    // Ad reward requests (/api/ads/reward)
    adRewardMax: isProduction ? 10 : 60,
    adRewardWindowMs: 15 * 60 * 1000, // 15 minutes

    // Global safety net for every request, per IP (all endpoints except /health)
    // Prod: 120 req/min
    // Dev: 1200 req/min
    globalMax: isProduction ? 120 : 1200,
    globalWindowMs: 60 * 1000, // 1 minute

    // All authenticated endpoints, per user
    // Prod: 60 req/min
    // Dev: 600 req/min
    userMax: isProduction ? 60 : 600,
    userWindowMs: 60 * 1000, // 1 minute

    // Purchase verification (/api/purchases/verify), per user - calls Google Play
    // Prod: 5 req/min
    // Dev: 50 req/min
    purchaseMax: isProduction ? 5 : 50,
    purchaseWindowMs: 60 * 1000, // 1 minute

    // AdMob SSV callback (/api/ads/ssv), per IP - unauthenticated, may fetch Google keys
    // Prod: 60 req/min
    // Dev: 600 req/min
    ssvMax: isProduction ? 60 : 600,
    ssvWindowMs: 60 * 1000, // 1 minute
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
    // How far back the voided purchases sync looks (Google keeps 30 days).
    // A window wider than the scheduler interval makes a missed run harmless.
    voidedLookbackDays: Math.min(
      30,
      Math.max(1, parseIntEnv("VOIDED_PURCHASES_LOOKBACK_DAYS", 7)),
    ),
  },
  redis: {
    // Namespaces every Redis key (e.g. "dev" or "prod"), so environments that
    // share one Redis cannot read or count against each other's data.
    // Empty = keys are stored without a prefix.
    keyPrefix: process.env.REDIS_KEY_PREFIX || "",
  },
  internal: {
    // Shared secret for endpoints called by Cloud Scheduler (header x-internal-secret).
    // Empty = internal endpoints are disabled.
    secret: process.env.INTERNAL_API_SECRET || "",
    // Secret in the Pub/Sub push URL (?token=...) for Google Play notifications.
    // A push subscription cannot send custom headers. Empty = endpoint disabled.
    playNotificationsSecret: process.env.PLAY_RTDN_SECRET || "",
  },
};
