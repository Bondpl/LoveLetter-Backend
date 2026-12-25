import { getMessaging } from "firebase-admin/messaging";
import { NotificationRepository } from "./notification/NotificationRepository";
import { logEvent } from "./util/logger";

export class NotificationService {
  constructor(private notificationRepository: NotificationRepository) {}

  /** Sends one data push and logs the outcome. Never throws; returns whether FCM accepted it. */
  private async sendDataMessage(
    userId: string,
    token: string,
    data: Record<string, string>,
  ): Promise<boolean> {
    const message = {
      data,
      token,
      android: {
        priority: "high" as const,
      },
    };

    try {
      await getMessaging().send(message);
      logEvent("info", "push.sent", { type: data.type, userId });
      return true;
    } catch (error: any) {
      logEvent("error", "push.failed", {
        type: data.type,
        userId,
        code: error?.code,
        message: error?.message,
      });

      if (
        error.code === "messaging/invalid-registration-token" ||
        error.code === "messaging/registration-token-not-registered"
      ) {
        logEvent("warn", "push.token_removed", { userId, code: error.code });
        try {
          await this.notificationRepository.removeFCMToken(token);
        } catch (dbErr) {
          console.error("Failed to remove invalid token from DB:", dbErr);
        }
      }
      return false;
    }
  }

  /** Looks up the user's FCM token and pushes to it; a missing token is logged, not silent. */
  private async pushToUser(
    userId: string,
    data: Record<string, string>,
  ): Promise<void> {
    const token = await this.getFCMToken(userId);
    if (!token) {
      logEvent("warn", "push.skipped", {
        type: data.type,
        userId,
        reason: "no_fcm_token",
      });
      return;
    }

    await this.sendDataMessage(userId, token, data);
  }

  async notifyPartnerIfTokenExists(partnerId: string): Promise<void> {
    await this.pushToUser(partnerId, {
      type: "NEW_DRAWING",
      title: "New Drawing",
      body: "Your partner sent you a drawing!",
    });
  }

  async notifyPartnerJoined(
    partnerId: string,
    pairId: string,
    partnerPublicKey: string,
  ): Promise<void> {
    await this.pushToUser(partnerId, {
      type: "PAIR_CONNECTED",
      title: "LoveLetter",
      body: "Your partner has joined the pair!",
      pairId,
      partnerPublicKey,
    });
  }

  async notifyPartnerDisconnect(
    partnerId: string,
    pairId: string,
  ): Promise<void> {
    await this.pushToUser(partnerId, {
      type: "PAIR_DISCONNECTED",
      title: "Pair Disconnected",
      body: "Your partner has left the pair.",
      pairId,
    });
  }

  async notifyPartnerProUnlocked(
    partnerId: string,
    pairId: string,
  ): Promise<void> {
    await this.pushToUser(partnerId, {
      type: "PRO_UNLOCKED",
      title: "LoveLetter PRO",
      body: "Your partner unlocked LoveLetter PRO for both of you!",
      pairId,
    });
  }

  async notifyProRevoked(userId: string, pairId: string): Promise<void> {
    await this.pushToUser(userId, {
      type: "PRO_REVOKED",
      title: "LoveLetter PRO",
      body: "LoveLetter PRO was removed because the purchase was refunded.",
      pairId,
    });
  }

  async saveFCMToken(userId: string, fcmToken: string): Promise<void> {
    await this.notificationRepository.saveFCMToken(userId, fcmToken);
  }

  async getFCMToken(userId: string): Promise<string | null> {
    return this.notificationRepository.getFCMToken(userId);
  }

  async clearFCMToken(userId: string): Promise<void> {
    await this.notificationRepository.clearFCMToken(userId);
  }
}
