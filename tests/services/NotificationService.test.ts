jest.mock("firebase-admin/messaging", () => ({
  getMessaging: jest.fn(),
}));

import { getMessaging } from "firebase-admin/messaging";
import { NotificationService } from "../../src/NotificationService";
import { NotificationRepository } from "../../src/notification/NotificationRepository";
import {
  AsPool,
  CreateMockPool,
  CreateQueryResult,
  MockPool,
} from "../helper/pool.mock";

const mockGetMessaging = getMessaging as jest.Mock;

const PARTNER_ID = "user-partner";
const USER_ID = "user-0001";
const PAIR_ID = "pair-0001";
const PARTNER_PUBLIC_KEY = "public-key-of-partner";
const FCM_TOKEN = "fcm-token-of-partner";
const INVALID_TOKEN_CODES = [
  "messaging/invalid-registration-token",
  "messaging/registration-token-not-registered",
];

describe("NotificationService", () => {
  let service: NotificationService;
  let mockPool: MockPool;
  let mockSend: jest.Mock;
  let storedToken: string | null;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});

    storedToken = FCM_TOKEN;
    mockSend = jest.fn().mockResolvedValue("message-id");
    mockGetMessaging.mockReturnValue({ send: mockSend });

    mockPool = CreateMockPool();
    mockPool.query.mockImplementation(async (sql: string) =>
      sql.startsWith("SELECT")
        ? CreateQueryResult(storedToken === null ? [] : [{ fcm_token: storedToken }])
        : CreateQueryResult([]),
    );

    service = new NotificationService(
      new NotificationRepository(AsPool(mockPool)),
    );
  });

  describe("notifyPartnerIfTokenExists", () => {
    test("When partner has a token then a new drawing push is sent to it", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(mockSend).toHaveBeenCalledWith({
        token: FCM_TOKEN,
        android: { priority: "high" },
        data: {
          type: "NEW_DRAWING",
          title: "New Drawing",
          body: "Your partner sent you a drawing!",
        },
      });
    });
  });

  describe("notifyPartnerJoined", () => {
    test("When partner has a token then a pair connected push with the public key is sent to it", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyPartnerJoined(PARTNER_ID, PAIR_ID, PARTNER_PUBLIC_KEY);

      // Assert
      expect(mockSend).toHaveBeenCalledWith({
        token: FCM_TOKEN,
        android: { priority: "high" },
        data: {
          type: "PAIR_CONNECTED",
          title: "LoveLetter",
          body: "Your partner has joined the pair!",
          pairId: PAIR_ID,
          partnerPublicKey: PARTNER_PUBLIC_KEY,
        },
      });
    });
  });

  describe("notifyPartnerDisconnect", () => {
    test("When partner has a token then a pair disconnected push is sent to it", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyPartnerDisconnect(PARTNER_ID, PAIR_ID);

      // Assert
      expect(mockSend).toHaveBeenCalledWith({
        token: FCM_TOKEN,
        android: { priority: "high" },
        data: {
          type: "PAIR_DISCONNECTED",
          title: "Pair Disconnected",
          body: "Your partner has left the pair.",
          pairId: PAIR_ID,
        },
      });
    });
  });

  describe("notifyPartnerProUnlocked", () => {
    test("When partner has a token then a pro unlocked push is sent to it", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyPartnerProUnlocked(PARTNER_ID, PAIR_ID);

      // Assert
      expect(mockSend).toHaveBeenCalledWith({
        token: FCM_TOKEN,
        android: { priority: "high" },
        data: {
          type: "PRO_UNLOCKED",
          title: "LoveLetter PRO",
          body: "Your partner unlocked LoveLetter PRO for both of you!",
          pairId: PAIR_ID,
        },
      });
    });
  });

  describe("notifyProRevoked", () => {
    test("When user has a token then a pro revoked push is sent to it", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyProRevoked(USER_ID, PAIR_ID);

      // Assert
      expect(mockSend).toHaveBeenCalledWith({
        token: FCM_TOKEN,
        android: { priority: "high" },
        data: {
          type: "PRO_REVOKED",
          title: "LoveLetter PRO",
          body: "LoveLetter PRO was removed because the purchase was refunded.",
          pairId: PAIR_ID,
        },
      });
    });

    test("When user has no token then no push is sent", async () => {
      // Arrange
      storedToken = null;

      // Act
      await service.notifyProRevoked(USER_ID, PAIR_ID);

      // Assert
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("when the partner has no token", () => {
    test.each([
      [
        "new drawing",
        (target: NotificationService) =>
          target.notifyPartnerIfTokenExists(PARTNER_ID),
      ],
      [
        "pair connected",
        (target: NotificationService) =>
          target.notifyPartnerJoined(PARTNER_ID, PAIR_ID, PARTNER_PUBLIC_KEY),
      ],
      [
        "pair disconnected",
        (target: NotificationService) =>
          target.notifyPartnerDisconnect(PARTNER_ID, PAIR_ID),
      ],
      [
        "pro unlocked",
        (target: NotificationService) =>
          target.notifyPartnerProUnlocked(PARTNER_ID, PAIR_ID),
      ],
    ])(
      "When partner has no token then no %s push is sent",
      async (_label, notify) => {
        // Arrange
        storedToken = null;

        // Act
        await notify(service);

        // Assert
        expect(mockSend).not.toHaveBeenCalled();
      },
    );

    test("When the stored token is empty then no push is sent", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ fcm_token: null }]));

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("when sending a push fails", () => {
    test("When sending fails with an unknown error then the error is swallowed", async () => {
      // Arrange
      mockSend.mockRejectedValue(
        Object.assign(new Error("fcm unavailable"), { code: "messaging/internal-error" }),
      );

      // Act & Assert
      await expect(
        service.notifyPartnerIfTokenExists(PARTNER_ID),
      ).resolves.toBeUndefined();
    });

    test("When sending fails with an unknown error then the stored token is kept", async () => {
      // Arrange
      mockSend.mockRejectedValue(
        Object.assign(new Error("fcm unavailable"), { code: "messaging/internal-error" }),
      );

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("SET fcm_token = NULL"),
        [FCM_TOKEN],
      );
    });

    test.each(INVALID_TOKEN_CODES.map((code) => [code]))(
      "When FCM reports %s then the stored token is removed",
      async (code) => {
        // Arrange
        mockSend.mockRejectedValue(Object.assign(new Error("bad token"), { code }));

        // Act
        await service.notifyPartnerIfTokenExists(PARTNER_ID);

        // Assert
        expect(mockPool.query).toHaveBeenCalledWith(
          expect.stringContaining("SET fcm_token = NULL"),
          [FCM_TOKEN],
        );
      },
    );

    test("When removing the invalid token fails then the error is swallowed", async () => {
      // Arrange
      mockSend.mockRejectedValue(
        Object.assign(new Error("bad token"), { code: INVALID_TOKEN_CODES[0] }),
      );
      mockPool.query.mockImplementation(async (sql: string) => {
        if (sql.startsWith("SELECT")) {
          return CreateQueryResult([{ fcm_token: FCM_TOKEN }]);
        }
        throw new Error("database unavailable");
      });

      // Act & Assert
      await expect(
        service.notifyPartnerIfTokenExists(PARTNER_ID),
      ).resolves.toBeUndefined();
    });
  });

  describe("push logging", () => {
    const loggedEvents = (): Record<string, unknown>[] =>
      (console.log as jest.Mock).mock.calls
        .map(([line]) => JSON.parse(line as string));

    test("When a push is sent then a push.sent event with the user id is logged", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(loggedEvents()).toContainEqual({
        severity: "INFO",
        event: "push.sent",
        type: "NEW_DRAWING",
        userId: PARTNER_ID,
      });
    });

    test("When the user has no token then a push.skipped warning is logged", async () => {
      // Arrange
      storedToken = null;

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(loggedEvents()).toContainEqual({
        severity: "WARN",
        event: "push.skipped",
        type: "NEW_DRAWING",
        userId: PARTNER_ID,
        reason: "no_fcm_token",
      });
    });

    test("When FCM fails then a push.failed error with the FCM code is logged", async () => {
      // Arrange
      mockSend.mockRejectedValue(
        Object.assign(new Error("fcm unavailable"), { code: "messaging/internal-error" }),
      );

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(loggedEvents()).toContainEqual({
        severity: "ERROR",
        event: "push.failed",
        type: "NEW_DRAWING",
        userId: PARTNER_ID,
        code: "messaging/internal-error",
        message: "fcm unavailable",
      });
    });

    test("When FCM rejects the token then push.token_removed is logged without the token", async () => {
      // Arrange
      mockSend.mockRejectedValue(
        Object.assign(new Error("bad token"), { code: INVALID_TOKEN_CODES[0] }),
      );

      // Act
      await service.notifyPartnerIfTokenExists(PARTNER_ID);

      // Assert
      expect(loggedEvents()).toContainEqual({
        severity: "WARN",
        event: "push.token_removed",
        userId: PARTNER_ID,
        code: INVALID_TOKEN_CODES[0],
      });
      expect(JSON.stringify(loggedEvents())).not.toContain(FCM_TOKEN);
    });
  });

  describe("saveFCMToken", () => {
    test("When token is saved then it is detached from other users", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.saveFCMToken(USER_ID, FCM_TOKEN);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("id != $2"),
        [FCM_TOKEN, USER_ID],
      );
    });

    test("When token is saved then it is stored for the user", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.saveFCMToken(USER_ID, FCM_TOKEN);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("SET fcm_token = $2 WHERE id = $1"),
        [USER_ID, FCM_TOKEN],
      );
    });
  });

  describe("getFCMToken", () => {
    test("When user has a token then it is returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.getFCMToken(USER_ID);

      // Assert
      expect(result).toStrictEqual(FCM_TOKEN);
    });

    test("When user does not exist then null is returned", async () => {
      // Arrange
      storedToken = null;

      // Act
      const result = await service.getFCMToken(USER_ID);

      // Assert
      expect(result).toBeNull();
    });

    test("When user has no token then null is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ fcm_token: null }]));

      // Act
      const result = await service.getFCMToken(USER_ID);

      // Assert
      expect(result).toBeNull();
    });
  });

  describe("clearFCMToken", () => {
    test("When token is cleared then it is removed for that user", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.clearFCMToken(USER_ID);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("SET fcm_token = NULL WHERE id = $1"),
        [USER_ID],
      );
    });
  });
});
