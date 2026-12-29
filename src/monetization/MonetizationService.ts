import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { PoolClient } from "pg";
import { config } from "../config";
import { NotificationService } from "../NotificationService";
import { QuotaStatus, VerifyPurchaseResponse } from "../types/requests";
import { AppError, ErrorCode } from "../util/appError";
import { logEvent } from "../util/logger";
import { QuotaCache } from "../util/redisClient";
import { MonetizationRepository, RevokedPro } from "./MonetizationRepository";

const ADMOB_VERIFIER_KEYS_URL =
  "https://www.gstatic.com/admob/reward/verifier-keys.json";
const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ANDROID_PUBLISHER_SCOPE =
  "https://www.googleapis.com/auth/androidpublisher";

interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

// Values defined by the Google Play Developer API (purchases.products).
enum PurchaseState {
  Purchased = 0,
  Canceled = 1,
  Pending = 2,
}

enum AcknowledgementState {
  NotAcknowledged = 0,
  Acknowledged = 1,
}

interface GoogleProductPurchase {
  purchaseState?: PurchaseState;
  acknowledgementState?: AcknowledgementState;
}

interface GoogleVoidedPurchasesPage {
  voidedPurchases?: Array<{ purchaseToken?: string }>;
  tokenPagination?: { nextPageToken?: string };
}

// Pub/Sub push body: the Play notification is base64 JSON in message.data.
interface PubSubPushBody {
  message?: { data?: unknown };
}

interface PlayDeveloperNotification {
  packageName?: string;
  testNotification?: unknown;
  voidedPurchaseNotification?: { purchaseToken?: unknown };
}

export interface PlayNotificationResult {
  status: "ignored" | "unchanged" | "revoked";
}

export interface VoidedSyncResult {
  checked: number;
  revoked: number;
  failed: number;
}

const VOIDED_PURCHASES_MAX_RESULTS = 1000;
// Guards against a runaway loop if Google keeps returning a next page token.
const VOIDED_PURCHASES_MAX_PAGES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export class MonetizationService {
  private ssvKeyCache: Map<string, crypto.KeyObject> = new Map();
  private ssvKeysFetchedAt = 0;
  private cachedAccessToken: { token: string; expiresAtMs: number } | null =
    null;

  constructor(
    private monetizationRepository: MonetizationRepository,
    private quotaCache: QuotaCache,
    private notificationService: NotificationService,
  ) {}

  async getUserQuota(userId: string, tx?: PoolClient): Promise<QuotaStatus> {
    const state = await this.monetizationRepository.getUserQuotaState(
      userId,
      tx,
    );
    const dailyFreeLimit = config.monetization.freeDailyDrawingLimit;
    const freeRemaining = Math.max(0, dailyFreeLimit - state.dailyFreeUsed);

    return {
      isPro: state.isPro,
      dailyFreeLimit,
      dailyFreeUsed: state.dailyFreeUsed,
      freeRemaining,
      adCredits: state.adCredits,
      canSend: state.isPro || freeRemaining > 0 || state.adCredits > 0,
      nextFreeResetAt: this.quotaCache.getNextUtcMidnightIso(),
    };
  }

  async assertCanSendDrawing(userId: string): Promise<void> {
    const quota = await this.getUserQuota(userId);
    if (!quota.canSend) {
      throw new AppError(
        ErrorCode.QUOTA_EXCEEDED,
        "Daily free drawing limit reached. Watch a rewarded ad or upgrade to PRO to send more.",
        403,
        { quota },
      );
    }
  }

  async consumeDrawingQuota(userId: string, tx?: PoolClient): Promise<void> {
    const pair = await this.monetizationRepository.getActivePairForUser(
      userId,
      tx,
    );
    if (pair?.isPro) {
      return;
    }

    const consumed = await this.monetizationRepository.consumeOneSend(
      userId,
      config.monetization.freeDailyDrawingLimit,
      tx,
    );

    if (!consumed) {
      const quota = await this.getUserQuota(userId, tx);
      throw new AppError(
        ErrorCode.QUOTA_EXCEEDED,
        "Daily free drawing limit reached. Watch a rewarded ad or upgrade to PRO to send more.",
        403,
        { quota },
      );
    }
  }

  async claimClientAdReward(userId: string): Promise<QuotaStatus> {
    if (config.monetization.admobSsvOnly) {
      throw new AppError(
        ErrorCode.SSV_REQUIRED,
        "Client-side reward claiming is disabled; rewards are granted via AdMob SSV.",
        403,
      );
    }

    const cooldownClaimed = await this.quotaCache.claimAdCooldown(
      userId,
      config.monetization.adRewardCooldownSec,
    );
    if (!cooldownClaimed) {
      throw new AppError(
        ErrorCode.AD_REWARD_COOLDOWN,
        `Please wait ${config.monetization.adRewardCooldownSec} seconds between ad rewards.`,
        429,
      );
    }

    try {
      const granted = await this.monetizationRepository.grantAdReward(
        userId,
        1,
        config.monetization.maxDailyAdRewards,
      );

      if (!granted) {
        await this.quotaCache.releaseAdCooldown(userId);
        throw new AppError(
          ErrorCode.AD_REWARD_LIMIT_REACHED,
          "Maximum daily ad reward limit reached.",
          429,
        );
      }
    } catch (err) {
      if (!(err instanceof AppError)) {
        await this.quotaCache.releaseAdCooldown(userId);
      }
      throw err;
    }

    return this.getUserQuota(userId);
  }

  async handleAdMobSsvCallback(rawOriginalUrl: string): Promise<void> {
    const queryIndex = rawOriginalUrl.indexOf("?");
    const queryString =
      queryIndex !== -1 ? rawOriginalUrl.substring(queryIndex + 1) : "";

    const sigParamIndex = queryString.indexOf("&signature=");
    if (sigParamIndex === -1) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Missing signature parameter in SSV callback",
        400,
      );
    }

    const signedMessage = queryString.substring(0, sigParamIndex);
    const params = new URLSearchParams(queryString);

    const signatureEnc = params.get("signature");
    const keyId = params.get("key_id");
    const transactionId = params.get("transaction_id");
    const userId = params.get("custom_data") || params.get("user_id");
    const rawAmount = params.get("reward_amount");

    if (!signatureEnc || !keyId || !transactionId || !userId) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Missing required SSV parameters (signature, key_id, transaction_id, custom_data)",
        400,
      );
    }

    const publicKey = await this.getAdMobPublicKey(keyId);
    if (!publicKey) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        `Unknown AdMob verifier key_id: ${keyId}`,
        403,
      );
    }

    let base64Sig = signatureEnc.replace(/-/g, "+").replace(/_/g, "/");
    while (base64Sig.length % 4 !== 0) {
      base64Sig += "=";
    }
    const signatureBuffer = Buffer.from(base64Sig, "base64");

    const verifier = crypto.createVerify("sha256");
    verifier.update(signedMessage);
    verifier.end();

    if (!verifier.verify(publicKey, signatureBuffer)) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        "Invalid AdMob SSV signature",
        403,
      );
    }

    const isNewTransaction =
      await this.quotaCache.claimSsvTransaction(transactionId);
    if (!isNewTransaction) {
      return; // Idempotent retry from Google
    }

    const amount = Math.max(
      1,
      Math.min(10, parseInt(rawAmount || "1", 10) || 1),
    );

    try {
      await this.monetizationRepository.grantAdReward(
        userId,
        amount,
        config.monetization.maxDailyAdRewards,
      );
    } catch (err) {
      // Let Google's retry grant the reward.
      await this.quotaCache.releaseSsvTransaction(transactionId);
      throw err;
    }
  }

  async verifyAndActivatePro(
    userId: string,
    purchaseToken: string,
    productId: string,
  ): Promise<VerifyPurchaseResponse> {
    try {
      return await this.activatePro(userId, purchaseToken, productId);
    } catch (err) {
      if (err instanceof AppError) {
        // Expected rejections (wrong product, not paired, Google says no): visible, but not errors.
        logEvent(err.status >= 500 ? "error" : "warn", "purchase.rejected", {
          userId,
          productId: productId.trim(),
          code: err.code,
          status: err.status,
          message: err.message,
        });
      }
      throw err;
    }
  }

  private async activatePro(
    userId: string,
    purchaseToken: string,
    productId: string,
  ): Promise<VerifyPurchaseResponse> {
    const trimmedToken = purchaseToken.trim();
    const trimmedProductId = productId.trim();

    if (trimmedProductId !== config.monetization.proProductId) {
      throw new AppError(
        ErrorCode.INVALID_PURCHASE,
        `Unsupported productId: ${trimmedProductId}`,
        400,
      );
    }

    const pair = await this.monetizationRepository.getActivePairForUser(userId);
    if (!pair || !pair.isPaired) {
      throw new AppError(
        ErrorCode.NOT_IN_PAIR,
        "User must be in an active pair to activate PRO",
        403,
      );
    }

    if (!config.monetization.devAllowUnverifiedPurchases) {
      await this.verifyGooglePlayProductPurchase(
        trimmedToken,
        trimmedProductId,
      );
    }

    await this.monetizationRepository.activateProForPair(
      pair.pairId,
      trimmedProductId,
      trimmedToken,
      userId,
    );

    // Never log the purchase token. verified=false means the dev bypass accepted it.
    const verified = !config.monetization.devAllowUnverifiedPurchases;
    logEvent(verified ? "info" : "warn", "purchase.activated", {
      userId,
      pairId: pair.pairId,
      productId: trimmedProductId,
      alreadyPro: pair.isPro,
      verified,
    });

    // pair.isPro is the state before activation: re-verifying must not push again.
    if (pair.partnerId && !pair.isPro) {
      try {
        await this.notificationService.notifyPartnerProUnlocked(
          pair.partnerId,
          pair.pairId,
        );
      } catch (err) {
        console.error("Failed to send PRO_UNLOCKED push to partner:", err);
      }
    }

    return {
      isPro: true,
      productId: trimmedProductId,
      pairId: pair.pairId,
    };
  }

  /**
   * Asks Google for purchases refunded / charged back in the lookback window and
   * takes PRO away from the pairs that bought them. Safe to run repeatedly:
   * a purchase that is already voided in the database is skipped.
   */
  async syncVoidedPurchases(): Promise<VoidedSyncResult> {
    const purchaseTokens = await this.fetchVoidedPurchaseTokens();
    const result: VoidedSyncResult = {
      checked: purchaseTokens.length,
      revoked: 0,
      failed: 0,
    };

    for (const purchaseToken of purchaseTokens) {
      try {
        if (await this.revokePurchase(purchaseToken)) {
          result.revoked++;
        }
      } catch (err) {
        // One bad purchase must not block the rest; the next run retries it.
        result.failed++;
        console.error("Failed to revoke voided purchase:", err);
      }
    }

    return result;
  }

  /**
   * Handles one Google Play real-time developer notification delivered by a
   * Pub/Sub push subscription. Only voided purchase notifications change
   * anything; everything else (including the test notification) is acknowledged
   * and ignored, because a retry could never fix it.
   * A database failure is rethrown so that Pub/Sub delivers the message again.
   */
  async handlePlayNotification(body: unknown): Promise<PlayNotificationResult> {
    const notification = this.decodePlayNotification(body);
    if (!notification) {
      logEvent("warn", "play_notification.ignored", { reason: "undecodable" });
      return { status: "ignored" };
    }

    const expectedPackage = config.monetization.googlePlayPackageName;
    if (expectedPackage && notification.packageName !== expectedPackage) {
      logEvent("warn", "play_notification.ignored", {
        reason: "other_package",
      });
      return { status: "ignored" };
    }

    const purchaseToken = notification.voidedPurchaseNotification?.purchaseToken;
    if (typeof purchaseToken !== "string" || purchaseToken === "") {
      logEvent("info", "play_notification.ignored", {
        reason: notification.testNotification ? "test" : "not_voided_purchase",
      });
      return { status: "ignored" };
    }

    const revoked = await this.revokePurchase(purchaseToken);
    if (!revoked) {
      logEvent("info", "purchase.void_unchanged", { source: "rtdn" });
      return { status: "unchanged" };
    }

    logEvent("info", "purchase.voided", {
      source: "rtdn",
      pairId: revoked.pairId,
    });
    return { status: "revoked" };
  }

  private decodePlayNotification(
    body: unknown,
  ): PlayDeveloperNotification | null {
    const data = (body as PubSubPushBody | null | undefined)?.message?.data;
    if (typeof data !== "string") return null;

    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(data, "base64").toString("utf8"),
      );
      return parsed !== null && typeof parsed === "object"
        ? (parsed as PlayDeveloperNotification)
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Voids the purchase in the database and tells both members of the pair.
   * Returns null when nothing changed (see revokeVoidedPurchase).
   */
  private async revokePurchase(
    purchaseToken: string,
  ): Promise<RevokedPro | null> {
    const revoked =
      await this.monetizationRepository.revokeVoidedPurchase(purchaseToken);
    if (!revoked) return null;

    // The database is already updated: a push failure must not undo it.
    for (const userId of revoked.userIds) {
      try {
        await this.notificationService.notifyProRevoked(userId, revoked.pairId);
      } catch (err) {
        console.error("Failed to send PRO_REVOKED push:", err);
      }
    }
    return revoked;
  }

  private async fetchVoidedPurchaseTokens(): Promise<string[]> {
    const accessToken = await this.getGoogleAccessToken();
    const packageName = encodeURIComponent(
      config.monetization.googlePlayPackageName,
    );
    const baseUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/purchases/voidedpurchases`;

    const endTime = Date.now();
    const startTime =
      endTime - config.monetization.voidedLookbackDays * DAY_MS;

    const purchaseTokens: string[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < VOIDED_PURCHASES_MAX_PAGES; page++) {
      const params = new URLSearchParams({
        startTime: String(startTime),
        endTime: String(endTime),
        maxResults: String(VOIDED_PURCHASES_MAX_RESULTS),
        // 0 = one-time purchases only (PRO is a one-time product).
        type: "0",
      });
      if (pageToken) params.set("token", pageToken);

      const res = await fetch(`${baseUrl}?${params.toString()}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!res.ok) {
        const errText = await res.text();
        console.error("Google Play voided purchases request failed:", errText);
        throw new AppError(
          ErrorCode.PURCHASE_VERIFICATION_FAILED,
          "Could not fetch voided purchases from Google Play",
          502,
        );
      }

      const body = (await res.json()) as GoogleVoidedPurchasesPage;
      for (const entry of body.voidedPurchases ?? []) {
        if (entry.purchaseToken) purchaseTokens.push(entry.purchaseToken);
      }

      pageToken = body.tokenPagination?.nextPageToken;
      if (!pageToken) break;
    }

    return purchaseTokens;
  }

  private async getAdMobPublicKey(
    keyId: string,
  ): Promise<crypto.KeyObject | null> {
    const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;
    const cacheStale = Date.now() - this.ssvKeysFetchedAt > TWELVE_HOURS_MS;

    if (!cacheStale && this.ssvKeyCache.has(keyId)) {
      return this.ssvKeyCache.get(keyId) ?? null;
    }

    const response = await fetch(ADMOB_VERIFIER_KEYS_URL);
    if (!response.ok) {
      throw new AppError(
        ErrorCode.INTERNAL_ERROR,
        "Failed to fetch AdMob SSV verifier keys",
        502,
      );
    }

    const data = (await response.json()) as {
      keys?: Array<{ keyId: number | string; pem: string }>;
    };

    const nextMap = new Map<string, crypto.KeyObject>();
    for (const entry of data.keys ?? []) {
      nextMap.set(String(entry.keyId), crypto.createPublicKey(entry.pem));
    }

    this.ssvKeyCache = nextMap;
    this.ssvKeysFetchedAt = Date.now();

    return this.ssvKeyCache.get(keyId) ?? null;
  }

  private async getGoogleAccessToken(): Promise<string> {
    if (
      this.cachedAccessToken &&
      Date.now() < this.cachedAccessToken.expiresAtMs - 60_000
    ) {
      return this.cachedAccessToken.token;
    }

    const rawCreds = config.monetization.googlePlayServiceAccountJson;
    const packageName = config.monetization.googlePlayPackageName;

    if (!rawCreds || !packageName) {
      throw new AppError(
        ErrorCode.BILLING_NOT_CONFIGURED,
        "Google Play purchase verification is not configured on the server.",
        503,
      );
    }

    let creds: ServiceAccountCredentials;
    try {
      creds = JSON.parse(rawCreds) as ServiceAccountCredentials;
    } catch {
      throw new AppError(
        ErrorCode.BILLING_NOT_CONFIGURED,
        "Invalid GOOGLE_PLAY_SERVICE_ACCOUNT_JSON format.",
        500,
      );
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const tokenUri = creds.token_uri || GOOGLE_OAUTH_TOKEN_URL;

    const assertion = jwt.sign(
      {
        iss: creds.client_email,
        scope: ANDROID_PUBLISHER_SCOPE,
        aud: tokenUri,
        iat: nowSec,
        exp: nowSec + 3600,
      },
      creds.private_key,
      { algorithm: "RS256" },
    );

    const tokenRes = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      console.error("Google OAuth token exchange failed:", errText);
      throw new AppError(
        ErrorCode.PURCHASE_VERIFICATION_FAILED,
        "Failed to authenticate with Google Play API",
        502,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token: string;
      expires_in?: number;
    };

    this.cachedAccessToken = {
      token: tokenData.access_token,
      expiresAtMs: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
    };

    return tokenData.access_token;
  }

  private async verifyGooglePlayProductPurchase(
    purchaseToken: string,
    productId: string,
  ): Promise<void> {
    const accessToken = await this.getGoogleAccessToken();
    const packageName = encodeURIComponent(
      config.monetization.googlePlayPackageName,
    );
    const encodedProduct = encodeURIComponent(productId);
    const encodedToken = encodeURIComponent(purchaseToken);

    const baseUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${packageName}/purchases/products/${encodedProduct}/tokens/${encodedToken}`;

    const verifyRes = await fetch(baseUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!verifyRes.ok) {
      const errText = await verifyRes.text();
      console.error("Google Play purchase verification error:", errText);
      if (verifyRes.status === 400 || verifyRes.status === 404) {
        throw new AppError(
          ErrorCode.INVALID_PURCHASE,
          "Invalid or unknown Google Play purchase token",
          400,
        );
      }
      throw new AppError(
        ErrorCode.PURCHASE_VERIFICATION_FAILED,
        "Could not verify purchase with Google Play",
        502,
      );
    }

    const purchase = (await verifyRes.json()) as GoogleProductPurchase;

    if (purchase.purchaseState !== PurchaseState.Purchased) {
      throw new AppError(
        ErrorCode.INVALID_PURCHASE,
        "Purchase is not in a completed/purchased state",
        400,
      );
    }

    // Acknowledge one-time purchase if not yet acknowledged (prevents 3-day auto-refund)
    if (
      purchase.acknowledgementState === AcknowledgementState.NotAcknowledged
    ) {
      const ackRes = await fetch(`${baseUrl}:acknowledge`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      });

      if (!ackRes.ok) {
        const ackErr = await ackRes.text();
        console.error("Google Play purchase acknowledgement failed:", ackErr);
        throw new AppError(
          ErrorCode.PURCHASE_VERIFICATION_FAILED,
          "Failed to acknowledge Google Play purchase",
          502,
        );
      }
    }
  }
}
