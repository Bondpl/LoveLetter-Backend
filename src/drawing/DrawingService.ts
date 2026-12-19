import { DrawingRepository } from "../drawing/DrawingRepository";
import { NotificationService } from "../NotificationService";
import { SaveFcmTokenInput, QuotaStatus } from "../types/requests";
import { SignedUrl } from "../types/SignedUrl";
import { Drawing } from "../types/Drawing";
import { AppError, ErrorCode } from "../util/appError";
import { DrawingCache } from "../util/redisClient";
import { MonetizationService } from "../monetization/MonetizationService";

export class DrawingService {
  constructor(
    private drawingRepository: DrawingRepository,
    private notificationService: NotificationService,
    private drawingCache: DrawingCache,
    private monetizationService: MonetizationService,
  ) {}

  async addNewDrawing(senderId: string): Promise<SignedUrl> {
    await this.monetizationService.assertCanSendDrawing(senderId);
    const signedUrl = await this.drawingRepository.sendSignedUrl(senderId);
    return signedUrl;
  }

  async confirmUploadDrawingAndNotify(
    senderId: string,
    fileKey: string,
    iv: string,
  ): Promise<QuotaStatus> {
    const { partnerId, alreadyConfirmed } =
      await this.drawingRepository.confirmDrawing(senderId, fileKey, iv, (tx) =>
        this.monetizationService.consumeDrawingQuota(senderId, tx),
      );

    if (partnerId) {
      await this.drawingCache.clearDrawing(partnerId);
      // A repeated confirmation must not push the partner again.
      if (!alreadyConfirmed) {
        await this.notificationService.notifyPartnerIfTokenExists(partnerId);
      }
    }

    return this.monetizationService.getUserQuota(senderId);
  }

  async getNewDrawing(userId: string): Promise<Drawing | null> {
    const cached = await this.drawingCache.getLatestDrawing(userId);
    if (cached) return cached;

    const drawing = await this.drawingRepository.getLatestDrawing(userId);
    if (drawing) {
      await this.drawingCache.saveLatestDrawing(userId, drawing);
    }
    return drawing;
  }

  async saveFcmToken(FcmTokenRequest: SaveFcmTokenInput): Promise<void> {
    if (!FcmTokenRequest.token) {
      throw new AppError(
        ErrorCode.FCM_TOKEN_REQUIRED,
        "FCM token is required",
        400,
      );
    }

    await this.notificationService.saveFCMToken(
      FcmTokenRequest.userId,
      FcmTokenRequest.token,
    );
  }
}
