import { DrawingService } from "../../src/drawing/DrawingService";
import { DrawingRepository } from "../../src/drawing/DrawingRepository";
import { NotificationService } from "../../src/NotificationService";
import { MonetizationService } from "../../src/monetization/MonetizationService";
import { Drawing } from "../../src/types/Drawing";
import { SignedUrl } from "../../src/types/SignedUrl";
import { AppError, ErrorCode } from "../../src/util/appError";
import { DrawingCache } from "../../src/util/redisClient";
import { CreateMockDrawingCache } from "../helper/drawing-cache.mock";
import { CreateMockDrawingRepository } from "../helper/drawing-repository.mock";
import { CreateMockMonetizationService } from "../helper/monetization-service.mock";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import { CreateDefaultQuotaStatus } from "../helper/quota-status";

const SENDER_ID = "user-sender";
const PARTNER_ID = "user-partner";
const FILE_KEY = "drawings/pair-0001/1777593600000.png";
const IV = "initialization-vector";
const SIGNED_URL: SignedUrl = {
  S3URL: "https://bucket.example/upload",
  filekey: FILE_KEY,
};
const CACHED_DRAWING: Drawing = {
  imageUrl: "https://cdn/cached.png",
  iv: "iv-cached",
};
const STORED_DRAWING: Drawing = {
  imageUrl: "https://cdn/stored.png",
  iv: "iv-stored",
};

describe("DrawingService", () => {
  let service: DrawingService;
  let mockDrawingRepository: jest.Mocked<DrawingRepository>;
  let mockNotificationService: jest.Mocked<NotificationService>;
  let mockDrawingCache: jest.Mocked<DrawingCache>;
  let mockMonetizationService: jest.Mocked<MonetizationService>;

  beforeEach(() => {
    jest.resetAllMocks();

    mockDrawingRepository = CreateMockDrawingRepository();
    mockNotificationService = CreateMockNotificationService();
    mockDrawingCache = CreateMockDrawingCache();
    mockMonetizationService = CreateMockMonetizationService();

    mockMonetizationService.assertCanSendDrawing.mockResolvedValue(undefined);
    mockMonetizationService.getUserQuota.mockResolvedValue(
      CreateDefaultQuotaStatus(),
    );
    mockDrawingRepository.sendSignedUrl.mockResolvedValue(SIGNED_URL);
    mockDrawingRepository.confirmDrawing.mockResolvedValue({
      partnerId: PARTNER_ID,
      alreadyConfirmed: false,
    });
    mockDrawingRepository.getLatestDrawing.mockResolvedValue(STORED_DRAWING);
    mockDrawingCache.getLatestDrawing.mockResolvedValue(null);
    mockDrawingCache.saveLatestDrawing.mockResolvedValue(undefined);
    mockDrawingCache.clearDrawing.mockResolvedValue(undefined);
    mockNotificationService.notifyPartnerIfTokenExists.mockResolvedValue(
      undefined,
    );
    mockNotificationService.saveFCMToken.mockResolvedValue(undefined);

    service = new DrawingService(
      mockDrawingRepository,
      mockNotificationService,
      mockDrawingCache,
      mockMonetizationService,
    );
  });

  describe("addNewDrawing", () => {
    test("When sender may send a drawing then the signed upload URL is returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.addNewDrawing(SENDER_ID);

      // Assert
      expect(result).toStrictEqual(SIGNED_URL);
    });

    test("When sender has no quota left then the quota error is thrown", async () => {
      // Arrange
      const quotaError = new AppError(
        ErrorCode.QUOTA_EXCEEDED,
        "No drawings left today",
        403,
      );
      mockMonetizationService.assertCanSendDrawing.mockRejectedValue(
        quotaError,
      );

      // Act
      const error = await service.addNewDrawing(SENDER_ID).catch((e) => e);

      // Assert
      expect(error).toStrictEqual(quotaError);
    });

    test("When sender has no quota left then no signed upload URL is issued", async () => {
      // Arrange
      mockMonetizationService.assertCanSendDrawing.mockRejectedValue(
        new AppError(ErrorCode.QUOTA_EXCEEDED, "No drawings left today", 403),
      );

      // Act
      await service.addNewDrawing(SENDER_ID).catch((e) => e);

      // Assert
      expect(mockDrawingRepository.sendSignedUrl).not.toHaveBeenCalled();
    });
  });

  describe("confirmUploadDrawingAndNotify", () => {
    test("When upload is confirmed then the current quota of the sender is returned", async () => {
      // Arrange
      const quota = CreateDefaultQuotaStatus();
      quota.dailyFreeUsed = 1;
      quota.freeRemaining = 1;
      mockMonetizationService.getUserQuota.mockResolvedValue(quota);

      // Act
      const result = await service.confirmUploadDrawingAndNotify(
        SENDER_ID,
        FILE_KEY,
        IV,
      );

      // Assert
      expect(result).toStrictEqual(quota);
    });

    test("When upload is confirmed then the quota of the sender is consumed by the repository hook", async () => {
      // Arrange
      mockDrawingRepository.confirmDrawing.mockImplementation(
        async (_senderId, _fileKey, _iv, beforeInsert) => {
          await beforeInsert?.({} as never);
          return { partnerId: PARTNER_ID, alreadyConfirmed: false };
        },
      );

      // Act
      await service.confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV);

      // Assert
      expect(mockMonetizationService.consumeDrawingQuota).toHaveBeenCalledWith(
        SENDER_ID,
        {},
      );
    });

    test("When the upload was already confirmed then the partner is not notified again", async () => {
      // Arrange
      mockDrawingRepository.confirmDrawing.mockResolvedValue({
        partnerId: PARTNER_ID,
        alreadyConfirmed: true,
      });

      // Act
      await service.confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV);

      // Assert
      expect(
        mockNotificationService.notifyPartnerIfTokenExists,
      ).not.toHaveBeenCalled();
    });

    test("When upload is confirmed then the cached drawing of the partner is cleared", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV);

      // Assert
      expect(mockDrawingCache.clearDrawing).toHaveBeenCalledWith(PARTNER_ID);
    });

    test("When upload is confirmed then the partner is notified", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV);

      // Assert
      expect(
        mockNotificationService.notifyPartnerIfTokenExists,
      ).toHaveBeenCalledWith(PARTNER_ID);
    });

    test("When confirming the drawing fails then the error is thrown", async () => {
      // Arrange
      const confirmError = new AppError(
        ErrorCode.FILE_NOT_FOUND,
        "Uploaded file not found in storage",
        400,
      );
      mockDrawingRepository.confirmDrawing.mockRejectedValue(confirmError);

      // Act
      const error = await service
        .confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(error).toStrictEqual(confirmError);
    });

    test("When confirming the drawing fails then the partner is not notified", async () => {
      // Arrange
      mockDrawingRepository.confirmDrawing.mockRejectedValue(
        new AppError(ErrorCode.FILE_NOT_FOUND, "Uploaded file not found", 400),
      );

      // Act
      await service
        .confirmUploadDrawingAndNotify(SENDER_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(
        mockNotificationService.notifyPartnerIfTokenExists,
      ).not.toHaveBeenCalled();
    });
  });

  describe("getNewDrawing", () => {
    test("When the drawing is cached then the cached drawing is returned", async () => {
      // Arrange
      mockDrawingCache.getLatestDrawing.mockResolvedValue(CACHED_DRAWING);

      // Act
      const result = await service.getNewDrawing(SENDER_ID);

      // Assert
      expect(result).toStrictEqual(CACHED_DRAWING);
    });

    test("When the drawing is not cached then the stored drawing is returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await service.getNewDrawing(SENDER_ID);

      // Assert
      expect(result).toStrictEqual(STORED_DRAWING);
    });

    test("When the drawing is not cached then the stored drawing is saved to the cache", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.getNewDrawing(SENDER_ID);

      // Assert
      expect(mockDrawingCache.saveLatestDrawing).toHaveBeenCalledWith(
        SENDER_ID,
        STORED_DRAWING,
      );
    });

    test("When there is no drawing anywhere then null is returned", async () => {
      // Arrange
      mockDrawingRepository.getLatestDrawing.mockResolvedValue(null);

      // Act
      const result = await service.getNewDrawing(SENDER_ID);

      // Assert
      expect(result).toBeNull();
    });

    test("When there is no drawing anywhere then nothing is saved to the cache", async () => {
      // Arrange
      mockDrawingRepository.getLatestDrawing.mockResolvedValue(null);

      // Act
      await service.getNewDrawing(SENDER_ID);

      // Assert
      expect(mockDrawingCache.saveLatestDrawing).not.toHaveBeenCalled();
    });
  });

  describe("saveFcmToken", () => {
    test("When token is provided then it is saved for the user", async () => {
      // Arrange
      const fcmToken = "fcm-token-value";

      // Act
      await service.saveFcmToken({ userId: SENDER_ID, token: fcmToken });

      // Assert
      expect(mockNotificationService.saveFCMToken).toHaveBeenCalledWith(
        SENDER_ID,
        fcmToken,
      );
    });

    test.each([[""], [undefined], [null]])(
      "When token is %p then FCM_TOKEN_REQUIRED error with status 400 is thrown",
      async (missingToken) => {
        // Arrange
        const input = {
          userId: SENDER_ID,
          token: missingToken as unknown as string,
        };

        // Act
        const error = await service.saveFcmToken(input).catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.FCM_TOKEN_REQUIRED);
        expect(error.status).toStrictEqual(400);
      },
    );
  });
});
