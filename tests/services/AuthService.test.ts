import { createHash } from "node:crypto";
jest.mock("../../src/util/dataBaseConnector", () => ({
  withTransaction: jest.fn(),
}));

import jwt from "jsonwebtoken";
import { PoolClient } from "pg";
import { AuthService } from "../../src/auth/AuthService";
import { AuthRepository } from "../../src/auth/AuthRepository";
import { NotificationService } from "../../src/NotificationService";
import { PairRow } from "../../src/types/requests";
import { ErrorCode } from "../../src/util/appError";
import { withTransaction } from "../../src/util/dataBaseConnector";
import { DrawingCache, TokenCache } from "../../src/util/redisClient";
import { CreateMockAuthRepository } from "../helper/auth-repository.mock";
import { CreateMockDrawingCache } from "../helper/drawing-cache.mock";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import {
  CreateDefaultPairRow,
  DEFAULT_PAIR_CODE,
  DEFAULT_PAIR_ID,
  DEFAULT_USER1_ID,
  DEFAULT_USER2_ID,
} from "../helper/pair-row";
import { CreateMockTokenCache } from "../helper/token-cache.mock";

const mockWithTransaction = withTransaction as jest.Mock;

const JWT_SECRET = "test-secret";
const NEW_USER_ID = "user-new";
const PUBLIC_KEY = "public-key-of-new-user";
const PAIR_CODE_PATTERN = /^\d{6}$/;
const PG_UNIQUE_VIOLATION = "23505";
const PG_SERIALIZATION_FAILURE = "40001";
const CACHED_TOKEN_VERSION = 3;
const STORED_TOKEN_VERSION = 5;
const PUBLIC_KEY_BY_USER_ID: Record<string, string> = {
  [DEFAULT_USER1_ID]: "public-key-of-user-1",
  [DEFAULT_USER2_ID]: "public-key-of-user-2",
};

const mockTx = {} as PoolClient;

const createDatabaseError = (code: string): Error =>
  Object.assign(new Error(`database error ${code}`), { code });

const DEVICE_ID = "android-id";

describe("AuthService", () => {
  let service: AuthService;
  let mockAuthRepository: jest.Mocked<AuthRepository>;
  let mockTokenCache: jest.Mocked<TokenCache>;
  let mockNotificationService: jest.Mocked<NotificationService>;
  let mockDrawingCache: jest.Mocked<DrawingCache>;
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    process.env.JWT_SECRET = JWT_SECRET;

    mockAuthRepository = CreateMockAuthRepository();
    mockTokenCache = CreateMockTokenCache();
    mockNotificationService = CreateMockNotificationService();
    mockDrawingCache = CreateMockDrawingCache();

    mockWithTransaction.mockImplementation(
      async (callback: (tx: PoolClient) => unknown) => callback(mockTx),
    );
    mockTokenCache.getTokenVersion.mockResolvedValue(CACHED_TOKEN_VERSION);
    mockAuthRepository.createUser.mockResolvedValue(NEW_USER_ID);

    service = new AuthService(
      mockAuthRepository,
      mockTokenCache,
      mockNotificationService,
      mockDrawingCache,
    );
  });

  afterAll(() => {
    process.env.JWT_SECRET = originalJwtSecret;
  });

  describe("createAnonymousUser", () => {
    beforeEach(() => {
      mockAuthRepository.createPair.mockResolvedValue(DEFAULT_PAIR_ID);
      mockAuthRepository.cleanupExpiredPairs.mockResolvedValue(0);
    });

    test("When user is created then token, pair code and user id are returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(result).toStrictEqual({
        token: expect.any(String),
        pairCode: expect.stringMatching(PAIR_CODE_PATTERN),
        userId: NEW_USER_ID,
      });
    });

    test("When user is created then token carries user id and token version", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(jwt.verify(result.token, JWT_SECRET)).toStrictEqual(
        expect.objectContaining({
          userId: NEW_USER_ID,
          tokenVersion: CACHED_TOKEN_VERSION,
        }),
      );
    });

    test("When user is created then public key is stored inside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(mockAuthRepository.createUser).toHaveBeenCalledWith(
        PUBLIC_KEY,
        createHash("sha256").update(DEVICE_ID).digest("hex"),
        mockTx,
      );
    });

    test("When user is created then returned pair code is the one saved for the user", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(mockAuthRepository.createPair).toHaveBeenCalledWith(
        NEW_USER_ID,
        result.pairCode,
        mockTx,
      );
    });

    test("When user is created then expired pairs are cleaned inside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(mockAuthRepository.cleanupExpiredPairs).toHaveBeenCalledWith(
        mockTx,
      );
    });

    test("When pair code collides once then user is created with another pair code", async () => {
      // Arrange
      let remainingCollisions = 1;
      mockAuthRepository.createPair.mockImplementation(async () => {
        if (remainingCollisions > 0) {
          remainingCollisions -= 1;
          throw createDatabaseError(PG_UNIQUE_VIOLATION);
        }
        return DEFAULT_PAIR_ID;
      });

      // Act
      const result = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(result).toStrictEqual({
        token: expect.any(String),
        pairCode: expect.stringMatching(PAIR_CODE_PATTERN),
        userId: NEW_USER_ID,
      });
    });

    test("When database fails with an error other than a pair code collision then that error is thrown", async () => {
      // Arrange
      const databaseError = createDatabaseError(PG_SERIALIZATION_FAILURE);
      mockAuthRepository.createPair.mockRejectedValue(databaseError);

      // Act
      const error = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID).catch((e) => e);

      // Assert
      expect(error).toStrictEqual(databaseError);
    });

    test("When JWT secret is not configured then internal error with status 500 is thrown", async () => {
      // Arrange
      delete process.env.JWT_SECRET;

      // Act
      const error = await service.createAnonymousUser(PUBLIC_KEY, DEVICE_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.INTERNAL_ERROR);
      expect(error.status).toStrictEqual(500);
    });
  });

  describe("joinPairWithCode", () => {
    let pair: PairRow;

    beforeEach(() => {
      pair = CreateDefaultPairRow();
      mockAuthRepository.findPairByCode.mockImplementation(async (code) =>
        code === DEFAULT_PAIR_CODE ? pair : null,
      );
      mockAuthRepository.joinPair.mockResolvedValue(true);
      mockAuthRepository.getUserPublicKey.mockImplementation(
        async (userId) => PUBLIC_KEY_BY_USER_ID[userId] as string,
      );
      mockNotificationService.notifyPartnerJoined.mockResolvedValue(undefined);
    });

    test("When pair code is valid then token, pair id, user id and partner public key are returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(result).toStrictEqual({
        token: expect.any(String),
        pairId: DEFAULT_PAIR_ID,
        userId: NEW_USER_ID,
        partnerPublicKey: PUBLIC_KEY_BY_USER_ID[DEFAULT_USER1_ID],
      });
    });

    test("When pair is joined then token carries the new user id", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(jwt.verify(result.token, JWT_SECRET)).toStrictEqual(
        expect.objectContaining({ userId: NEW_USER_ID }),
      );
    });

    test.each([
      [`  ${DEFAULT_PAIR_CODE}  `],
      [`${DEFAULT_PAIR_CODE}\n`],
      [Number(DEFAULT_PAIR_CODE)],
    ])("When pair code is %p then the pair is found", async (rawPairCode) => {
      // Arrange
      const pairCode = rawPairCode as unknown as string;

      // Act
      const result = await service.joinPairWithCode(pairCode, PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(result.pairId).toStrictEqual(DEFAULT_PAIR_ID);
    });

    test("When no open pair matches the code then PAIR_NOT_FOUND error with status 400 is thrown", async () => {
      // Arrange
      const unknownPairCode = "000000";

      // Act
      const error = await service
        .joinPairWithCode(unknownPairCode, PUBLIC_KEY, DEVICE_ID)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.PAIR_NOT_FOUND);
      expect(error.status).toStrictEqual(400);
    });

    test("When the pair already has a second user then PAIR_FULL error with status 403 is thrown", async () => {
      // Arrange
      pair.user2_id = DEFAULT_USER2_ID;

      // Act
      const error = await service
        .joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.PAIR_FULL);
      expect(error.status).toStrictEqual(403);
    });

    test("When someone else fills the pair first then PAIR_RACE_CONDITION error with status 409 is thrown", async () => {
      // Arrange
      mockAuthRepository.joinPair.mockResolvedValue(false);

      // Act
      const error = await service
        .joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.PAIR_RACE_CONDITION);
      expect(error.status).toStrictEqual(409);
    });

    test("When pair is joined then the first user is notified with the new public key", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(mockNotificationService.notifyPartnerJoined).toHaveBeenCalledWith(
        DEFAULT_USER1_ID,
        DEFAULT_PAIR_ID,
        PUBLIC_KEY,
      );
    });

    test("When joining fails then the first user is not notified", async () => {
      // Arrange
      mockAuthRepository.joinPair.mockResolvedValue(false);

      // Act
      await service.joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID).catch((e) => e);

      // Assert
      expect(mockNotificationService.notifyPartnerJoined).not.toHaveBeenCalled();
    });

    test("When notifying the first user fails then the join still succeeds", async () => {
      // Arrange
      mockNotificationService.notifyPartnerJoined.mockRejectedValue(
        new Error("push service unavailable"),
      );

      // Act
      const result = await service.joinPairWithCode(DEFAULT_PAIR_CODE, PUBLIC_KEY, DEVICE_ID);

      // Assert
      expect(result.userId).toStrictEqual(NEW_USER_ID);
    });
  });

  describe("leavePair", () => {
    beforeEach(() => {
      mockAuthRepository.leavePair.mockResolvedValue({
        partnerId: DEFAULT_USER2_ID,
        pairId: DEFAULT_PAIR_ID,
      });
      mockAuthRepository.incrementTokenVersion.mockResolvedValue(
        STORED_TOKEN_VERSION,
      );
      mockNotificationService.notifyPartnerDisconnect.mockResolvedValue(
        undefined,
      );
      mockNotificationService.clearFCMToken.mockResolvedValue(undefined);
      mockTokenCache.clearTokenVersion.mockResolvedValue(undefined);
      mockDrawingCache.clearDrawing.mockResolvedValue(undefined);
    });

    test("When user leaves a pair with a partner then the partner is notified about the disconnect", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(
        mockNotificationService.notifyPartnerDisconnect,
      ).toHaveBeenCalledWith(DEFAULT_USER2_ID, DEFAULT_PAIR_ID);
    });

    test("When user leaves without a partner then nobody is notified", async () => {
      // Arrange
      mockAuthRepository.leavePair.mockResolvedValue({
        partnerId: null,
        pairId: null,
      });

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(
        mockNotificationService.notifyPartnerDisconnect,
      ).not.toHaveBeenCalled();
    });

    test("When user leaves a pair then the push token of that user is cleared", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(mockNotificationService.clearFCMToken).toHaveBeenCalledWith(
        DEFAULT_USER1_ID,
      );
    });

    test("When user leaves a pair then the stored token version of that user is incremented", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(mockAuthRepository.incrementTokenVersion).toHaveBeenCalledWith(
        DEFAULT_USER1_ID,
      );
    });

    test("When user leaves a pair then the cached token version of that user is dropped", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(mockTokenCache.clearTokenVersion).toHaveBeenCalledWith(
        DEFAULT_USER1_ID,
      );
    });

    test("When user leaves a pair with a partner then cached drawings of both users are cleared", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(mockDrawingCache.clearDrawing.mock.calls).toStrictEqual([
        [DEFAULT_USER1_ID],
        [DEFAULT_USER2_ID],
      ]);
    });

    test("When user leaves without a partner then only the cached drawing of that user is cleared", async () => {
      // Arrange
      mockAuthRepository.leavePair.mockResolvedValue({
        partnerId: null,
        pairId: null,
      });

      // Act
      await service.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(mockDrawingCache.clearDrawing.mock.calls).toStrictEqual([
        [DEFAULT_USER1_ID],
      ]);
    });

    test("When the service has no drawing cache then leaving a pair still completes", async () => {
      // Arrange
      const serviceWithoutDrawingCache = new AuthService(
        mockAuthRepository,
        mockTokenCache,
        mockNotificationService,
      );

      // Act & Assert
      await expect(
        serviceWithoutDrawingCache.leavePair(DEFAULT_USER1_ID),
      ).resolves.toBeUndefined();
    });
  });

  describe("getTokenVersion", () => {
    test.each([[0], [CACHED_TOKEN_VERSION]])(
      "When cached token version is %i then it is returned instead of the stored one",
      async (cachedVersion) => {
        // Arrange
        mockTokenCache.getTokenVersion.mockResolvedValue(cachedVersion);
        mockAuthRepository.getTokenVersion.mockResolvedValue(
          STORED_TOKEN_VERSION,
        );

        // Act
        const result = await service.getTokenVersion(DEFAULT_USER1_ID);

        // Assert
        expect(result).toStrictEqual(cachedVersion);
      },
    );

    test("When token version is not cached then the stored version is returned", async () => {
      // Arrange
      mockTokenCache.getTokenVersion.mockResolvedValue(null);
      mockAuthRepository.getTokenVersion.mockResolvedValue(STORED_TOKEN_VERSION);

      // Act
      const result = await service.getTokenVersion(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(STORED_TOKEN_VERSION);
    });

    test("When token version is not cached then the stored version is saved to the cache", async () => {
      // Arrange
      mockTokenCache.getTokenVersion.mockResolvedValue(null);
      mockAuthRepository.getTokenVersion.mockResolvedValue(STORED_TOKEN_VERSION);

      // Act
      await service.getTokenVersion(DEFAULT_USER1_ID);

      // Assert
      expect(mockTokenCache.setTokenVersion).toHaveBeenCalledWith(
        DEFAULT_USER1_ID,
        STORED_TOKEN_VERSION,
      );
    });
  });

  describe("getPairStatus", () => {
    let pair: PairRow;

    beforeEach(() => {
      pair = CreateDefaultPairRow();
      pair.user2_id = DEFAULT_USER2_ID;
      mockAuthRepository.findPairByUserId.mockResolvedValue(pair);
      mockAuthRepository.getUserPublicKey.mockImplementation(
        async (userId) => PUBLIC_KEY_BY_USER_ID[userId] as string,
      );
    });

    test("When user has no pair then the user is reported as not paired", async () => {
      // Arrange
      mockAuthRepository.findPairByUserId.mockResolvedValue(null);

      // Act
      const result = await service.getPairStatus(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ isPaired: false });
    });

    test("When the pair has no second user yet then the user is reported as not paired", async () => {
      // Arrange
      pair.user2_id = null;

      // Act
      const result = await service.getPairStatus(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ isPaired: false });
    });

    test("When the first user asks then the status carries the public key of the second user", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.getPairStatus(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({
        isPaired: true,
        partnerPublicKey: PUBLIC_KEY_BY_USER_ID[DEFAULT_USER2_ID],
        pairId: DEFAULT_PAIR_ID,
        isPro: false,
      });
    });

    test("When the second user asks then the status carries the public key of the first user", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.getPairStatus(DEFAULT_USER2_ID);

      // Assert
      expect(result).toStrictEqual({
        isPaired: true,
        partnerPublicKey: PUBLIC_KEY_BY_USER_ID[DEFAULT_USER1_ID],
        pairId: DEFAULT_PAIR_ID,
        isPro: false,
      });
    });

    test.each([
      [true, true],
      [false, false],
      [null, false],
      [undefined, false],
    ])(
      "When pair pro flag is %p then isPro is %p",
      async (proFlag, expectedIsPro) => {
        // Arrange
        pair.is_pro = proFlag as unknown as boolean;

        // Act
        const result = await service.getPairStatus(DEFAULT_USER1_ID);

        // Assert
        expect(result).toStrictEqual(
          expect.objectContaining({ isPro: expectedIsPro }),
        );
      },
    );
  });
});
