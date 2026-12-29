import crypto from "node:crypto";
import { config } from "../../src/config";
import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import { MonetizationService } from "../../src/monetization/MonetizationService";
import { NotificationService } from "../../src/NotificationService";
import { ErrorCode } from "../../src/util/appError";
import { QuotaCache } from "../../src/util/redisClient";
import { CreateMockMonetizationRepository } from "../helper/monetization-repository.mock";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import { CreateMockQuotaCache } from "../helper/quota-cache.mock";

const FROZEN_NOW_MS = new Date("2026-05-01T00:00:00Z").getTime();
const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;

const USER_ID = "user-0001";
const PARTNER_ID = "user-0002";
const PAIR_ID = "pair-0001";
const NEXT_RESET_AT = "2026-05-02T00:00:00.000Z";

const FREE_DAILY_LIMIT = 2;
const AD_COOLDOWN_SEC = 20;
const MAX_DAILY_AD_REWARDS = 30;
const PRO_PRODUCT_ID = "test_pro_product";
const PACKAGE_NAME = "com.example.loveletter";
const PURCHASE_TOKEN = "purchase/token+1";
const ACCESS_TOKEN = "google-access-token";
const ACCESS_TOKEN_TTL_SEC = 3600;
const ACCESS_TOKEN_REFRESH_MARGIN_SEC = 60;
const SSV_KEY_ID = "3335741209";
const SSV_KEYS_TTL_MS = 12 * HOUR_MS;
const TRANSACTION_ID = "transaction-0001";
const VOIDED_LOOKBACK_DAYS = 7;
const DAY_MS = 24 * HOUR_MS;
const VOIDED_TOKEN_1 = "voided-token-1";
const VOIDED_TOKEN_2 = "voided-token-2";
const VOIDED_TOKEN_3 = "voided-token-3";
const NEXT_PAGE_TOKEN = "next-page-token";

const ADMOB_KEYS_URL =
  "https://www.gstatic.com/admob/reward/verifier-keys.json";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

const ssvKeyPair = crypto.generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
const ssvPublicKeyPem = ssvKeyPair.publicKey
  .export({ type: "spki", format: "pem" })
  .toString();
const serviceAccountKeyPair = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const serviceAccountJson = JSON.stringify({
  client_email: "billing@example.iam.gserviceaccount.com",
  private_key: serviceAccountKeyPair.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString(),
});

const testConfig = {
  freeDailyDrawingLimit: FREE_DAILY_LIMIT,
  adRewardCooldownSec: AD_COOLDOWN_SEC,
  maxDailyAdRewards: MAX_DAILY_AD_REWARDS,
  admobSsvOnly: false,
  proProductId: PRO_PRODUCT_ID,
  googlePlayPackageName: PACKAGE_NAME,
  googlePlayServiceAccountJson: serviceAccountJson,
  devAllowUnverifiedPurchases: false,
  voidedLookbackDays: VOIDED_LOOKBACK_DAYS,
};

const toBase64Url = (value: Buffer): string =>
  value
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const signSsvMessage = (message: string): string =>
  toBase64Url(
    crypto.createSign("sha256").update(message).sign(ssvKeyPair.privateKey),
  );

const buildSsvUrl = (
  overrides: Record<string, string | undefined> = {},
  buildTail: (signature: string) => string = (signature) =>
    `&signature=${signature}&key_id=${SSV_KEY_ID}`,
): string => {
  const params: Record<string, string | undefined> = {
    ad_network: "5450213213286189855",
    ad_unit: "1234567890",
    custom_data: USER_ID,
    reward_amount: "1",
    timestamp: "1777593600000",
    transaction_id: TRANSACTION_ID,
    ...overrides,
  };
  const message = Object.entries(params)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  return `/api/ads/ssv?${message}${buildTail(signSsvMessage(message))}`;
};

const createResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

describe("MonetizationService", () => {
  let service: MonetizationService;
  let mockRepository: jest.Mocked<MonetizationRepository>;
  let mockQuotaCache: jest.Mocked<QuotaCache>;
  let mockNotificationService: jest.Mocked<NotificationService>;
  let mockFetch: jest.Mock;
  let keysStatus: number;
  let tokenStatus: number;
  let purchaseStatus: number;
  let purchaseBody: unknown;
  let acknowledgeStatus: number;
  let voidedStatus: number;
  let voidedPages: unknown[];
  let voidedCalls: number;
  const originalConfig = { ...config.monetization };
  const originalFetch = global.fetch;

  const countFetchCalls = (url: string): number =>
    mockFetch.mock.calls.filter(([calledUrl]) => calledUrl === url).length;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: FROZEN_NOW_MS });
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(console, "log").mockImplementation(() => {});
    Object.assign(config.monetization, testConfig);

    keysStatus = 200;
    tokenStatus = 200;
    purchaseStatus = 200;
    purchaseBody = { purchaseState: 0, acknowledgementState: 1 };
    acknowledgeStatus = 200;
    voidedStatus = 200;
    voidedPages = [{ voidedPurchases: [] }];
    voidedCalls = 0;
    mockFetch = jest.fn(async (url: string) => {
      if (url.includes("/purchases/voidedpurchases")) {
        return createResponse(voidedStatus, voidedPages[voidedCalls++] ?? {});
      }
      if (url === ADMOB_KEYS_URL) {
        return createResponse(keysStatus, {
          keys: [{ keyId: Number(SSV_KEY_ID), pem: ssvPublicKeyPem }],
        });
      }
      if (url === GOOGLE_TOKEN_URL) {
        return createResponse(tokenStatus, {
          access_token: ACCESS_TOKEN,
          expires_in: ACCESS_TOKEN_TTL_SEC,
        });
      }
      if (url.endsWith(":acknowledge")) {
        return createResponse(acknowledgeStatus, {});
      }
      if (url.includes("/purchases/products/")) {
        return createResponse(purchaseStatus, purchaseBody);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    mockRepository = CreateMockMonetizationRepository();
    mockQuotaCache = CreateMockQuotaCache();
    mockNotificationService = CreateMockNotificationService();

    mockRepository.getUserQuotaState.mockResolvedValue({
      dailyFreeUsed: 0,
      adCredits: 0,
      isPro: false,
    });
    mockRepository.getActivePairForUser.mockResolvedValue({
      pairId: PAIR_ID,
      isPaired: true,
      isPro: false,
      partnerId: PARTNER_ID,
    });
    mockRepository.consumeOneSend.mockResolvedValue(true);
    mockRepository.grantAdReward.mockResolvedValue(true);
    mockRepository.activateProForPair.mockResolvedValue(undefined);
    mockQuotaCache.getNextUtcMidnightIso.mockReturnValue(NEXT_RESET_AT);
    mockQuotaCache.claimAdCooldown.mockResolvedValue(true);
    mockQuotaCache.releaseAdCooldown.mockResolvedValue(undefined);
    mockQuotaCache.claimSsvTransaction.mockResolvedValue(true);
    mockNotificationService.notifyPartnerProUnlocked.mockResolvedValue(
      undefined,
    );
    mockRepository.revokeVoidedPurchase.mockResolvedValue({
      pairId: PAIR_ID,
      userIds: [USER_ID, PARTNER_ID],
    });
    mockNotificationService.notifyProRevoked.mockResolvedValue(undefined);

    service = new MonetizationService(
      mockRepository,
      mockQuotaCache,
      mockNotificationService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    Object.assign(config.monetization, originalConfig);
    global.fetch = originalFetch;
  });

  describe("getQuota", () => {
    test("When user has used part of the free limit then the quota is reported", async () => {
      // Arrange
      mockRepository.getUserQuotaState.mockResolvedValue({
        dailyFreeUsed: 1,
        adCredits: 3,
        isPro: false,
      });

      // Act
      const result = await service.getUserQuota(USER_ID);

      // Assert
      expect(result).toStrictEqual({
        isPro: false,
        dailyFreeLimit: FREE_DAILY_LIMIT,
        dailyFreeUsed: 1,
        freeRemaining: 1,
        adCredits: 3,
        canSend: true,
        nextFreeResetAt: NEXT_RESET_AT,
      });
    });

    test.each([
      [0, 0, false, FREE_DAILY_LIMIT, true],
      [1, 0, false, 1, true],
      [FREE_DAILY_LIMIT, 0, false, 0, false],
      [FREE_DAILY_LIMIT + 3, 0, false, 0, false],
      [FREE_DAILY_LIMIT, 1, false, 0, true],
      [FREE_DAILY_LIMIT, 0, true, 0, true],
    ])(
      "When %i free sends are used with %i ad credits and pro %p then %i free sends remain and canSend is %p",
      async (
        dailyFreeUsed,
        adCredits,
        isPro,
        expectedRemaining,
        expectedCanSend,
      ) => {
        // Arrange
        mockRepository.getUserQuotaState.mockResolvedValue({
          dailyFreeUsed,
          adCredits,
          isPro,
        });

        // Act
        const result = await service.getUserQuota(USER_ID);

        // Assert
        expect(result).toStrictEqual(
          expect.objectContaining({
            freeRemaining: expectedRemaining,
            canSend: expectedCanSend,
          }),
        );
      },
    );
  });

  describe("assertCanSendDrawing", () => {
    test("When user can send then the check passes", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act & Assert
      await expect(
        service.assertCanSendDrawing(USER_ID),
      ).resolves.toBeUndefined();
    });

    test("When user has no sends left then QUOTA_EXCEEDED error with status 403 is thrown", async () => {
      // Arrange
      mockRepository.getUserQuotaState.mockResolvedValue({
        dailyFreeUsed: FREE_DAILY_LIMIT,
        adCredits: 0,
        isPro: false,
      });

      // Act
      const error = await service.assertCanSendDrawing(USER_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.QUOTA_EXCEEDED);
      expect(error.status).toStrictEqual(403);
    });

    test("When user has no sends left then the error carries the current quota", async () => {
      // Arrange
      mockRepository.getUserQuotaState.mockResolvedValue({
        dailyFreeUsed: FREE_DAILY_LIMIT,
        adCredits: 0,
        isPro: false,
      });

      // Act
      const error = await service.assertCanSendDrawing(USER_ID).catch((e) => e);

      // Assert
      expect(error.details).toStrictEqual({
        quota: expect.objectContaining({ canSend: false, freeRemaining: 0 }),
      });
    });
  });

  describe("consumeDrawingQuota", () => {
    test("When the pair is pro then no send is consumed", async () => {
      // Arrange
      mockRepository.getActivePairForUser.mockResolvedValue({
        pairId: PAIR_ID,
        isPaired: true,
        isPro: true,
        partnerId: PARTNER_ID,
      });

      // Act
      await service.consumeDrawingQuota(USER_ID);

      // Assert
      expect(mockRepository.consumeOneSend).not.toHaveBeenCalled();
    });

    test.each([
      [
        "the pair is not pro",
        {
          pairId: PAIR_ID,
          isPaired: true,
          isPro: false,
          partnerId: PARTNER_ID,
        },
      ],
      ["the user has no pair", null],
    ])(
      "When %s then one send is consumed against the daily limit",
      async (_label, pair) => {
        // Arrange
        mockRepository.getActivePairForUser.mockResolvedValue(pair);

        // Act
        await service.consumeDrawingQuota(USER_ID);

        // Assert
        expect(mockRepository.consumeOneSend).toHaveBeenCalledWith(
          USER_ID,
          FREE_DAILY_LIMIT,
          undefined,
        );
      },
    );

    test("When no send can be consumed then QUOTA_EXCEEDED error with status 403 is thrown", async () => {
      // Arrange
      mockRepository.consumeOneSend.mockResolvedValue(false);

      // Act
      const error = await service.consumeDrawingQuota(USER_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.QUOTA_EXCEEDED);
      expect(error.status).toStrictEqual(403);
    });

    test("When no send can be consumed then the error carries the current quota", async () => {
      // Arrange
      mockRepository.consumeOneSend.mockResolvedValue(false);

      // Act
      const error = await service.consumeDrawingQuota(USER_ID).catch((e) => e);

      // Assert
      expect(error.details).toStrictEqual({
        quota: expect.objectContaining({ dailyFreeLimit: FREE_DAILY_LIMIT }),
      });
    });
  });

  describe("claimClientAdReward", () => {
    test("When the reward is granted then the updated quota is returned", async () => {
      // Arrange
      mockRepository.getUserQuotaState.mockResolvedValue({
        dailyFreeUsed: FREE_DAILY_LIMIT,
        adCredits: 1,
        isPro: false,
      });

      // Act
      const result = await service.claimClientAdReward(USER_ID);

      // Assert
      expect(result).toStrictEqual(
        expect.objectContaining({ adCredits: 1, canSend: true }),
      );
    });

    test("When the reward is granted then one credit is granted under the daily reward limit", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.claimClientAdReward(USER_ID);

      // Assert
      expect(mockRepository.grantAdReward).toHaveBeenCalledWith(
        USER_ID,
        1,
        MAX_DAILY_AD_REWARDS,
      );
    });

    test("When the reward is claimed then the cooldown is claimed for the configured time", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.claimClientAdReward(USER_ID);

      // Assert
      expect(mockQuotaCache.claimAdCooldown).toHaveBeenCalledWith(
        USER_ID,
        AD_COOLDOWN_SEC,
      );
    });

    test("When only server-side verification is allowed then SSV_REQUIRED error with status 403 is thrown", async () => {
      // Arrange
      config.monetization.admobSsvOnly = true;

      // Act
      const error = await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.SSV_REQUIRED);
      expect(error.status).toStrictEqual(403);
    });

    test("When only server-side verification is allowed then no cooldown is claimed", async () => {
      // Arrange
      config.monetization.admobSsvOnly = true;

      // Act
      await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(mockQuotaCache.claimAdCooldown).not.toHaveBeenCalled();
    });

    test("When the cooldown is still active then AD_REWARD_COOLDOWN error with status 429 is thrown", async () => {
      // Arrange
      mockQuotaCache.claimAdCooldown.mockResolvedValue(false);

      // Act
      const error = await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.AD_REWARD_COOLDOWN);
      expect(error.status).toStrictEqual(429);
      expect(error.message).toStrictEqual(
        `Please wait ${AD_COOLDOWN_SEC} seconds between ad rewards.`,
      );
    });

    test("When the cooldown is still active then no reward is granted", async () => {
      // Arrange
      mockQuotaCache.claimAdCooldown.mockResolvedValue(false);

      // Act
      await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(mockRepository.grantAdReward).not.toHaveBeenCalled();
    });

    test("When the daily reward limit is reached then AD_REWARD_LIMIT_REACHED error with status 429 is thrown", async () => {
      // Arrange
      mockRepository.grantAdReward.mockResolvedValue(false);

      // Act
      const error = await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.AD_REWARD_LIMIT_REACHED);
      expect(error.status).toStrictEqual(429);
    });

    test("When the daily reward limit is reached then the cooldown is released", async () => {
      // Arrange
      mockRepository.grantAdReward.mockResolvedValue(false);

      // Act
      await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(mockQuotaCache.releaseAdCooldown).toHaveBeenCalledWith(USER_ID);
    });

    test("When granting fails unexpectedly then the error is thrown", async () => {
      // Arrange
      const databaseError = new Error("database unavailable");
      mockRepository.grantAdReward.mockRejectedValue(databaseError);

      // Act
      const error = await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(error).toStrictEqual(databaseError);
    });

    test("When granting fails unexpectedly then the cooldown is released", async () => {
      // Arrange
      mockRepository.grantAdReward.mockRejectedValue(
        new Error("database unavailable"),
      );

      // Act
      await service.claimClientAdReward(USER_ID).catch((e) => e);

      // Assert
      expect(mockQuotaCache.releaseAdCooldown).toHaveBeenCalledWith(USER_ID);
    });
  });

  describe("handleAdMobSsvCallback", () => {
    test("When the signature is valid then the reward is granted to the user", async () => {
      // Arrange
      const url = buildSsvUrl();

      // Act
      await service.handleAdMobSsvCallback(url);

      // Assert
      expect(mockRepository.grantAdReward).toHaveBeenCalledWith(
        USER_ID,
        1,
        MAX_DAILY_AD_REWARDS,
      );
    });

    test("When custom data is missing then the user id parameter is used", async () => {
      // Arrange
      const url = buildSsvUrl({ custom_data: undefined, user_id: PARTNER_ID });

      // Act
      await service.handleAdMobSsvCallback(url);

      // Assert
      expect(mockRepository.grantAdReward).toHaveBeenCalledWith(
        PARTNER_ID,
        1,
        MAX_DAILY_AD_REWARDS,
      );
    });

    test.each([
      ["3", 3],
      ["10", 10],
      ["25", 10],
      ["0", 1],
      ["-4", 1],
      ["abc", 1],
      [undefined, 1],
    ])(
      "When the reward amount is %p then %i credits are granted",
      async (rawAmount, expectedAmount) => {
        // Arrange
        const url = buildSsvUrl({ reward_amount: rawAmount });

        // Act
        await service.handleAdMobSsvCallback(url);

        // Assert
        expect(mockRepository.grantAdReward).toHaveBeenCalledWith(
          USER_ID,
          expectedAmount,
          MAX_DAILY_AD_REWARDS,
        );
      },
    );

    test("When the transaction was already processed then no reward is granted again", async () => {
      // Arrange
      mockQuotaCache.claimSsvTransaction.mockResolvedValue(false);
      const url = buildSsvUrl();

      // Act
      await service.handleAdMobSsvCallback(url);

      // Assert
      expect(mockRepository.grantAdReward).not.toHaveBeenCalled();
    });

    test("When the transaction is processed then it is claimed by its id", async () => {
      // Arrange
      const url = buildSsvUrl();

      // Act
      await service.handleAdMobSsvCallback(url);

      // Assert
      expect(mockQuotaCache.claimSsvTransaction).toHaveBeenCalledWith(
        TRANSACTION_ID,
      );
    });

    test("When granting the reward fails then the transaction is released for a retry", async () => {
      // Arrange
      const databaseError = new Error("db down");
      mockRepository.grantAdReward.mockRejectedValue(databaseError);
      const url = buildSsvUrl();

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error).toStrictEqual(databaseError);
      expect(mockQuotaCache.releaseSsvTransaction).toHaveBeenCalledWith(
        TRANSACTION_ID,
      );
    });

    test("When the url has no signature then VALIDATION_ERROR with status 400 is thrown", async () => {
      // Arrange
      const url = "/api/ads/ssv?custom_data=user-0001&transaction_id=t1";

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.VALIDATION_ERROR);
      expect(error.status).toStrictEqual(400);
    });

    test("When the url has no query string then VALIDATION_ERROR with status 400 is thrown", async () => {
      // Arrange
      const url = "/api/ads/ssv";

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.VALIDATION_ERROR);
      expect(error.status).toStrictEqual(400);
    });

    test.each([
      ["the key id", buildSsvUrl({}, (signature) => `&signature=${signature}`)],
      [
        "the signature value",
        buildSsvUrl({}, () => `&signature=&key_id=${SSV_KEY_ID}`),
      ],
      ["the transaction id", buildSsvUrl({ transaction_id: undefined })],
      ["the user", buildSsvUrl({ custom_data: undefined })],
    ])(
      "When %s is missing then VALIDATION_ERROR with status 400 is thrown",
      async (_label, url) => {
        // Arrange
        // (url built in the table)

        // Act
        const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.VALIDATION_ERROR);
        expect(error.status).toStrictEqual(400);
      },
    );

    test("When the key id is unknown then UNAUTHORIZED error with status 403 is thrown", async () => {
      // Arrange
      const url = buildSsvUrl(
        {},
        (signature) => `&signature=${signature}&key_id=999`,
      );

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.UNAUTHORIZED);
      expect(error.status).toStrictEqual(403);
    });

    test("When the signed message was tampered with then UNAUTHORIZED error with status 403 is thrown", async () => {
      // Arrange
      const url = buildSsvUrl().replace("reward_amount=1", "reward_amount=9");

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.UNAUTHORIZED);
      expect(error.status).toStrictEqual(403);
      expect(error.message).toStrictEqual("Invalid AdMob SSV signature");
    });

    test("When the signature is invalid then no transaction is claimed and no reward is granted", async () => {
      // Arrange
      const url = buildSsvUrl().replace("reward_amount=1", "reward_amount=9");

      // Act
      await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(mockRepository.grantAdReward).not.toHaveBeenCalled();
    });

    test("When AdMob keys cannot be fetched then INTERNAL_ERROR with status 502 is thrown", async () => {
      // Arrange
      keysStatus = 500;
      const url = buildSsvUrl();

      // Act
      const error = await service.handleAdMobSsvCallback(url).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.INTERNAL_ERROR);
      expect(error.status).toStrictEqual(502);
    });

    test("When two callbacks arrive within the cache lifetime then the AdMob keys are fetched once", async () => {
      // Arrange
      await service.handleAdMobSsvCallback(buildSsvUrl());

      // Act
      await service.handleAdMobSsvCallback(buildSsvUrl());

      // Assert
      expect(countFetchCalls(ADMOB_KEYS_URL)).toStrictEqual(1);
    });

    test("When the cached AdMob keys are older than twelve hours then they are fetched again", async () => {
      // Arrange
      await service.handleAdMobSsvCallback(buildSsvUrl());
      jest.setSystemTime(FROZEN_NOW_MS + SSV_KEYS_TTL_MS + 1);

      // Act
      await service.handleAdMobSsvCallback(buildSsvUrl());

      // Assert
      expect(countFetchCalls(ADMOB_KEYS_URL)).toStrictEqual(2);
    });
  });

  describe("verifyAndActivatePro", () => {
    test("When the product is not the pro product then INVALID_PURCHASE error with status 400 is thrown", async () => {
      // Arrange
      const otherProduct = "some_other_product";

      // Act
      const error = await service
        .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, otherProduct)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.INVALID_PURCHASE);
      expect(error.status).toStrictEqual(400);
    });

    test.each([
      ["the user has no pair", null],
      [
        "the pair has no second user",
        { pairId: PAIR_ID, isPaired: false, isPro: false, partnerId: null },
      ],
    ])(
      "When %s then NOT_IN_PAIR error with status 403 is thrown",
      async (_label, pair) => {
        // Arrange
        mockRepository.getActivePairForUser.mockResolvedValue(pair);

        // Act
        const error = await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.NOT_IN_PAIR);
        expect(error.status).toStrictEqual(403);
      },
    );

    describe("when unverified purchases are allowed", () => {
      beforeEach(() => {
        config.monetization.devAllowUnverifiedPurchases = true;
      });

      test("When the purchase is activated then the pro status of the pair is returned", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(result).toStrictEqual({
          isPro: true,
          productId: PRO_PRODUCT_ID,
          pairId: PAIR_ID,
        });
      });

      test("When the token and product have surrounding whitespace then trimmed values are stored", async () => {
        // Arrange
        const paddedToken = `  ${PURCHASE_TOKEN}  `;
        const paddedProduct = ` ${PRO_PRODUCT_ID}\n`;

        // Act
        await service.verifyAndActivatePro(USER_ID, paddedToken, paddedProduct);

        // Assert
        expect(mockRepository.activateProForPair).toHaveBeenCalledWith(
          PAIR_ID,
          PRO_PRODUCT_ID,
          PURCHASE_TOKEN,
          USER_ID,
        );
      });

      test("When the purchase is activated then Google Play is not contacted", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(mockFetch).not.toHaveBeenCalled();
      });

      test("When the purchase is activated then the partner is notified", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(
          mockNotificationService.notifyPartnerProUnlocked,
        ).toHaveBeenCalledWith(PARTNER_ID, PAIR_ID);
      });

      test("When the pair is already pro then the partner is not notified again", async () => {
        // Arrange
        mockRepository.getActivePairForUser.mockResolvedValue({
          pairId: PAIR_ID,
          isPaired: true,
          isPro: true,
          partnerId: PARTNER_ID,
        });

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(
          mockNotificationService.notifyPartnerProUnlocked,
        ).not.toHaveBeenCalled();
      });

      test("When the pair has no partner id then nobody is notified", async () => {
        // Arrange
        mockRepository.getActivePairForUser.mockResolvedValue({
          pairId: PAIR_ID,
          isPaired: true,
          isPro: false,
          partnerId: null,
        });

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(
          mockNotificationService.notifyPartnerProUnlocked,
        ).not.toHaveBeenCalled();
      });

      test("When notifying the partner fails then the purchase is still activated", async () => {
        // Arrange
        mockNotificationService.notifyPartnerProUnlocked.mockRejectedValue(
          new Error("push service unavailable"),
        );

        // Act
        const result = await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(result.isPro).toStrictEqual(true);
      });
    });

    describe("purchase logging", () => {
      const loggedEvents = (): Record<string, unknown>[] =>
        (console.log as jest.Mock).mock.calls.map(([line]) =>
          JSON.parse(line as string),
        );

      test("When a purchase is verified with Google then purchase.activated is logged with the user id", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(loggedEvents()).toContainEqual({
          severity: "INFO",
          event: "purchase.activated",
          userId: USER_ID,
          pairId: PAIR_ID,
          productId: PRO_PRODUCT_ID,
          alreadyPro: false,
          verified: true,
        });
      });

      test("When the dev bypass accepts a purchase then purchase.activated is logged as a warning", async () => {
        // Arrange
        config.monetization.devAllowUnverifiedPurchases = true;

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(loggedEvents()).toContainEqual(
          expect.objectContaining({
            severity: "WARN",
            event: "purchase.activated",
            verified: false,
          }),
        );
      });

      test("When a purchase is rejected then purchase.rejected is logged with the error code", async () => {
        // Arrange
        mockRepository.getActivePairForUser.mockResolvedValue(null);

        // Act
        await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch(() => undefined);

        // Assert
        expect(loggedEvents()).toContainEqual({
          severity: "WARN",
          event: "purchase.rejected",
          userId: USER_ID,
          productId: PRO_PRODUCT_ID,
          code: ErrorCode.NOT_IN_PAIR,
          status: 403,
          message: "User must be in an active pair to activate PRO",
        });
      });

      test.each([
        ["activated", true],
        ["rejected", false],
      ])(
        "When a purchase is %s then the purchase token is not part of the log",
        async (_label, hasPair) => {
          // Arrange
          if (!hasPair) {
            mockRepository.getActivePairForUser.mockResolvedValue(null);
          }

          // Act
          await service
            .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
            .catch(() => undefined);

          // Assert
          expect(JSON.stringify(loggedEvents())).not.toContain(PURCHASE_TOKEN);
        },
      );
    });

    describe("when purchases are verified with Google Play", () => {
      test("When the purchase is valid then it is activated and the pro status is returned", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(result).toStrictEqual({
          isPro: true,
          productId: PRO_PRODUCT_ID,
          pairId: PAIR_ID,
        });
      });

      test("When the purchase is verified then the token is looked up with the access token", async () => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(mockFetch).toHaveBeenCalledWith(
          `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(PACKAGE_NAME)}/purchases/products/${PRO_PRODUCT_ID}/tokens/${encodeURIComponent(PURCHASE_TOKEN)}`,
          {
            method: "GET",
            headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
          },
        );
      });

      test.each([
        ["package name", { googlePlayPackageName: "" }],
        ["service account", { googlePlayServiceAccountJson: "" }],
      ])(
        "When the %s is not configured then BILLING_NOT_CONFIGURED error with status 503 is thrown",
        async (_label, missingConfig) => {
          // Arrange
          Object.assign(config.monetization, missingConfig);

          // Act
          const error = await service
            .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
            .catch((e) => e);

          // Assert
          expect(error.code).toStrictEqual(ErrorCode.BILLING_NOT_CONFIGURED);
          expect(error.status).toStrictEqual(503);
        },
      );

      test("When the service account is not valid JSON then BILLING_NOT_CONFIGURED error with status 500 is thrown", async () => {
        // Arrange
        config.monetization.googlePlayServiceAccountJson = "{not json";

        // Act
        const error = await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.BILLING_NOT_CONFIGURED);
        expect(error.status).toStrictEqual(500);
      });

      test("When the Google token exchange fails then PURCHASE_VERIFICATION_FAILED error with status 502 is thrown", async () => {
        // Arrange
        tokenStatus = 401;

        // Act
        const error = await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(
          ErrorCode.PURCHASE_VERIFICATION_FAILED,
        );
        expect(error.status).toStrictEqual(502);
      });

      test.each([[400], [404]])(
        "When Google Play answers %i then INVALID_PURCHASE error with status 400 is thrown",
        async (status) => {
          // Arrange
          purchaseStatus = status;

          // Act
          const error = await service
            .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
            .catch((e) => e);

          // Assert
          expect(error.code).toStrictEqual(ErrorCode.INVALID_PURCHASE);
          expect(error.status).toStrictEqual(400);
        },
      );

      test.each([[500], [503], [403]])(
        "When Google Play answers %i then PURCHASE_VERIFICATION_FAILED error with status 502 is thrown",
        async (status) => {
          // Arrange
          purchaseStatus = status;

          // Act
          const error = await service
            .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
            .catch((e) => e);

          // Assert
          expect(error.code).toStrictEqual(
            ErrorCode.PURCHASE_VERIFICATION_FAILED,
          );
          expect(error.status).toStrictEqual(502);
        },
      );

      test.each([[1], [2], [undefined]])(
        "When the purchase state is %p then INVALID_PURCHASE error with status 400 is thrown",
        async (purchaseState) => {
          // Arrange
          purchaseBody = { purchaseState, acknowledgementState: 1 };

          // Act
          const error = await service
            .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
            .catch((e) => e);

          // Assert
          expect(error.code).toStrictEqual(ErrorCode.INVALID_PURCHASE);
          expect(error.status).toStrictEqual(400);
        },
      );

      test("When verification fails then the purchase is not activated", async () => {
        // Arrange
        purchaseStatus = 404;

        // Act
        await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(mockRepository.activateProForPair).not.toHaveBeenCalled();
      });

      test("When the purchase is not acknowledged yet then it is acknowledged", async () => {
        // Arrange
        purchaseBody = { purchaseState: 0, acknowledgementState: 0 };

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(mockFetch).toHaveBeenCalledWith(
          expect.stringMatching(/:acknowledge$/),
          expect.objectContaining({ method: "POST" }),
        );
      });

      test("When the purchase is already acknowledged then it is not acknowledged again", async () => {
        // Arrange
        purchaseBody = { purchaseState: 0, acknowledgementState: 1 };

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(mockFetch).not.toHaveBeenCalledWith(
          expect.stringMatching(/:acknowledge$/),
          expect.anything(),
        );
      });

      test("When acknowledging fails then PURCHASE_VERIFICATION_FAILED error with status 502 is thrown", async () => {
        // Arrange
        purchaseBody = { purchaseState: 0, acknowledgementState: 0 };
        acknowledgeStatus = 500;

        // Act
        const error = await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(
          ErrorCode.PURCHASE_VERIFICATION_FAILED,
        );
        expect(error.status).toStrictEqual(502);
      });

      test("When acknowledging fails then the purchase is not activated", async () => {
        // Arrange
        purchaseBody = { purchaseState: 0, acknowledgementState: 0 };
        acknowledgeStatus = 500;

        // Act
        await service
          .verifyAndActivatePro(USER_ID, PURCHASE_TOKEN, PRO_PRODUCT_ID)
          .catch((e) => e);

        // Assert
        expect(mockRepository.activateProForPair).not.toHaveBeenCalled();
      });

      test("When two purchases are verified within the access token lifetime then the token is requested once", async () => {
        // Arrange
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );
        jest.setSystemTime(
          FROZEN_NOW_MS +
            (ACCESS_TOKEN_TTL_SEC - ACCESS_TOKEN_REFRESH_MARGIN_SEC - 1) *
              SECOND_MS,
        );

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(countFetchCalls(GOOGLE_TOKEN_URL)).toStrictEqual(1);
      });

      test("When the access token is about to expire then a new one is requested", async () => {
        // Arrange
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );
        jest.setSystemTime(
          FROZEN_NOW_MS +
            (ACCESS_TOKEN_TTL_SEC - ACCESS_TOKEN_REFRESH_MARGIN_SEC) *
              SECOND_MS,
        );

        // Act
        await service.verifyAndActivatePro(
          USER_ID,
          PURCHASE_TOKEN,
          PRO_PRODUCT_ID,
        );

        // Assert
        expect(countFetchCalls(GOOGLE_TOKEN_URL)).toStrictEqual(2);
      });
    });
  });

  describe("syncVoidedPurchases", () => {
    const voidedCallUrl = (callIndex = 0): URL => {
      const calls = mockFetch.mock.calls.filter(([calledUrl]) =>
        String(calledUrl).includes("/purchases/voidedpurchases"),
      );
      return new URL(String(calls[callIndex]![0]));
    };

    test("When Google lists voided purchases then each purchase token is revoked in the repository", async () => {
      // Arrange
      voidedPages = [
        {
          voidedPurchases: [
            { purchaseToken: VOIDED_TOKEN_1 },
            { purchaseToken: VOIDED_TOKEN_2 },
          ],
        },
      ];

      // Act
      await service.syncVoidedPurchases();

      // Assert
      expect(
        mockRepository.revokeVoidedPurchase.mock.calls.map(([token]) => token),
      ).toStrictEqual([VOIDED_TOKEN_1, VOIDED_TOKEN_2]);
    });

    test("When Google lists nothing then the repository is not touched", async () => {
      // Arrange
      voidedPages = [{}];

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(result).toStrictEqual({ checked: 0, revoked: 0, failed: 0 });
      expect(mockRepository.revokeVoidedPurchase).not.toHaveBeenCalled();
    });

    test("When a list entry has no purchase token then it is ignored", async () => {
      // Arrange
      voidedPages = [
        { voidedPurchases: [{}, { purchaseToken: VOIDED_TOKEN_1 }] },
      ];

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(result.checked).toStrictEqual(1);
    });

    test("When a purchase is revoked then both members of the pair get the push", async () => {
      // Arrange
      voidedPages = [{ voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_1 }] }];

      // Act
      await service.syncVoidedPurchases();

      // Assert
      expect(
        mockNotificationService.notifyProRevoked.mock.calls,
      ).toStrictEqual([
        [USER_ID, PAIR_ID],
        [PARTNER_ID, PAIR_ID],
      ]);
    });

    test("When the repository changed nothing then nobody is notified", async () => {
      // Arrange
      voidedPages = [{ voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_1 }] }];
      mockRepository.revokeVoidedPurchase.mockResolvedValue(null);

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(result).toStrictEqual({ checked: 1, revoked: 0, failed: 0 });
      expect(mockNotificationService.notifyProRevoked).not.toHaveBeenCalled();
    });

    test("When one purchase fails to revoke then the others are still processed", async () => {
      // Arrange
      voidedPages = [
        {
          voidedPurchases: [
            { purchaseToken: VOIDED_TOKEN_1 },
            { purchaseToken: VOIDED_TOKEN_2 },
            { purchaseToken: VOIDED_TOKEN_3 },
          ],
        },
      ];
      mockRepository.revokeVoidedPurchase.mockRejectedValueOnce(
        new Error("database unavailable"),
      );

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(result).toStrictEqual({ checked: 3, revoked: 2, failed: 1 });
    });

    test("When a push fails then the purchase stays revoked and the other member is still notified", async () => {
      // Arrange
      voidedPages = [{ voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_1 }] }];
      mockNotificationService.notifyProRevoked.mockRejectedValueOnce(
        new Error("fcm unavailable"),
      );

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(result).toStrictEqual({ checked: 1, revoked: 1, failed: 0 });
      expect(mockNotificationService.notifyProRevoked).toHaveBeenCalledTimes(2);
    });

    test("When Google returns a next page token then the next page is requested with it", async () => {
      // Arrange
      voidedPages = [
        {
          voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_1 }],
          tokenPagination: { nextPageToken: NEXT_PAGE_TOKEN },
        },
        { voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_2 }] },
      ];

      // Act
      const result = await service.syncVoidedPurchases();

      // Assert
      expect(voidedCallUrl(1).searchParams.get("token")).toStrictEqual(
        NEXT_PAGE_TOKEN,
      );
      expect(result.checked).toStrictEqual(2);
    });

    test("When Google keeps returning a next page token then the paging stops at the page limit", async () => {
      // Arrange
      const endlessPage = {
        voidedPurchases: [{ purchaseToken: VOIDED_TOKEN_1 }],
        tokenPagination: { nextPageToken: NEXT_PAGE_TOKEN },
      };
      voidedPages = Array.from({ length: 100 }, () => endlessPage);

      // Act
      await service.syncVoidedPurchases();

      // Assert
      expect(voidedCalls).toStrictEqual(20);
    });

    test("When the list is requested then it covers the lookback window of one-time purchases", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.syncVoidedPurchases();

      // Assert
      const params = voidedCallUrl().searchParams;
      expect({
        startTime: params.get("startTime"),
        endTime: params.get("endTime"),
        type: params.get("type"),
        token: params.get("token"),
      }).toStrictEqual({
        startTime: String(FROZEN_NOW_MS - VOIDED_LOOKBACK_DAYS * DAY_MS),
        endTime: String(FROZEN_NOW_MS),
        type: "0",
        token: null,
      });
    });

    test("When the list is requested then the Google access token is sent", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.syncVoidedPurchases();

      // Assert
      const voidedCall = mockFetch.mock.calls.find(([calledUrl]) =>
        String(calledUrl).includes("/purchases/voidedpurchases"),
      )!;
      expect(voidedCall[1].headers).toStrictEqual({
        Authorization: `Bearer ${ACCESS_TOKEN}`,
      });
    });

    test("When Google rejects the list request then PURCHASE_VERIFICATION_FAILED error with status 502 is thrown", async () => {
      // Arrange
      voidedStatus = 500;

      // Act
      const error = await service.syncVoidedPurchases().catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.PURCHASE_VERIFICATION_FAILED);
      expect(error.status).toStrictEqual(502);
    });

    test("When Google rejects the list request then nothing is revoked", async () => {
      // Arrange
      voidedStatus = 500;

      // Act
      await service.syncVoidedPurchases().catch((e) => e);

      // Assert
      expect(mockRepository.revokeVoidedPurchase).not.toHaveBeenCalled();
    });

    test("When Google Play is not configured then BILLING_NOT_CONFIGURED error with status 503 is thrown", async () => {
      // Arrange
      config.monetization.googlePlayServiceAccountJson = "";

      // Act
      const error = await service.syncVoidedPurchases().catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.BILLING_NOT_CONFIGURED);
      expect(error.status).toStrictEqual(503);
    });
  });

  describe("handlePlayNotification", () => {
    const OTHER_PACKAGE_NAME = "com.example.other";

    const loggedEvents = (): Record<string, unknown>[] =>
      (console.log as jest.Mock).mock.calls.map(([line]) =>
        JSON.parse(line as string),
      );

    const pushBody = (notification: unknown) => ({
      message: {
        data: Buffer.from(JSON.stringify(notification)).toString("base64"),
      },
    });
    const voidedNotification = (purchaseToken: unknown = VOIDED_TOKEN_1) =>
      pushBody({
        packageName: PACKAGE_NAME,
        voidedPurchaseNotification: { purchaseToken },
      });

    test("When a voided purchase notification arrives then that purchase token is revoked", async () => {
      // Arrange
      const body = voidedNotification(VOIDED_TOKEN_1);

      // Act
      await service.handlePlayNotification(body);

      // Assert
      expect(mockRepository.revokeVoidedPurchase).toHaveBeenCalledWith(
        VOIDED_TOKEN_1,
      );
    });

    test("When the purchase is revoked then the status is revoked and both members get the push", async () => {
      // Arrange
      const body = voidedNotification();

      // Act
      const result = await service.handlePlayNotification(body);

      // Assert
      expect(result).toStrictEqual({ status: "revoked" });
      expect(mockNotificationService.notifyProRevoked.mock.calls).toStrictEqual(
        [
          [USER_ID, PAIR_ID],
          [PARTNER_ID, PAIR_ID],
        ],
      );
    });

    test("When the repository changed nothing then the status is unchanged and nobody is notified", async () => {
      // Arrange
      mockRepository.revokeVoidedPurchase.mockResolvedValue(null);
      const body = voidedNotification();

      // Act
      const result = await service.handlePlayNotification(body);

      // Assert
      expect(result).toStrictEqual({ status: "unchanged" });
      expect(mockNotificationService.notifyProRevoked).not.toHaveBeenCalled();
    });

    test("When a push fails then the purchase is still reported as revoked", async () => {
      // Arrange
      mockNotificationService.notifyProRevoked.mockRejectedValue(
        new Error("fcm unavailable"),
      );
      const body = voidedNotification();

      // Act
      const result = await service.handlePlayNotification(body);

      // Assert
      expect(result).toStrictEqual({ status: "revoked" });
    });

    test("When the database fails then the error is thrown so that Pub/Sub delivers the message again", async () => {
      // Arrange
      mockRepository.revokeVoidedPurchase.mockRejectedValue(
        new Error("database unavailable"),
      );
      const body = voidedNotification();

      // Act
      const error = await service.handlePlayNotification(body).catch((e) => e);

      // Assert
      expect(error.message).toStrictEqual("database unavailable");
    });

    test.each([
      ["a test notification", pushBody({ packageName: PACKAGE_NAME, testNotification: { version: "1.0" } })],
      ["another notification type", pushBody({ packageName: PACKAGE_NAME, oneTimeProductNotification: {} })],
      ["a voided purchase without a token", pushBody({ packageName: PACKAGE_NAME, voidedPurchaseNotification: {} })],
      ["a voided purchase with an empty token", voidedNotification("")],
      ["a voided purchase with a non-text token", voidedNotification(42)],
      ["a notification of another app", pushBody({ packageName: OTHER_PACKAGE_NAME, voidedPurchaseNotification: { purchaseToken: VOIDED_TOKEN_1 } })],
      ["a body without a message", {}],
      ["no body", undefined],
      ["message data that is not base64 JSON", { message: { data: "%%%not-json%%%" } }],
      ["message data that is JSON null", pushBody(null)],
    ])(
      "When the request is %s then it is ignored and nothing is revoked",
      async (_label, body) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await service.handlePlayNotification(body);

        // Assert
        expect(result).toStrictEqual({ status: "ignored" });
        expect(mockRepository.revokeVoidedPurchase).not.toHaveBeenCalled();
      },
    );

    test("When no package name is configured then a notification of any app is processed", async () => {
      // Arrange
      config.monetization.googlePlayPackageName = "";
      const body = pushBody({
        packageName: OTHER_PACKAGE_NAME,
        voidedPurchaseNotification: { purchaseToken: VOIDED_TOKEN_1 },
      });

      // Act
      const result = await service.handlePlayNotification(body);

      // Assert
      expect(result).toStrictEqual({ status: "revoked" });
    });

    test("When a purchase is revoked then the log has the pair but not the purchase token", async () => {
      // Arrange
      const body = voidedNotification(VOIDED_TOKEN_1);

      // Act
      await service.handlePlayNotification(body);

      // Assert
      expect(loggedEvents()).toStrictEqual([
        {
          severity: "INFO",
          event: "purchase.voided",
          source: "rtdn",
          pairId: PAIR_ID,
        },
      ]);
      expect(JSON.stringify(loggedEvents())).not.toContain(VOIDED_TOKEN_1);
    });
  });
});
