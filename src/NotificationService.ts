import { getMessaging } from "firebase-admin/messaging";
import { NotificationRepository } from "./notification/NotificationRepository";

export class NotificationService {
  constructor(private notificationRepository: NotificationRepository) {}

  private async sendDataMessage(
    token: string,
    data: Record<string, string>,
  ): Promise<void> {
    const message = {
      data,
      token,
      android: {
        priority: "high" as const,
      },
    };

    try {
      await getMessaging().send(message);
    } catch (error: any) {
      console.error(`Failed to send push notification (${data.type}):`, error);

      if (
        error.code === "messaging/invalid-registration-token" ||
        error.code === "messaging/registration-token-not-registered"
      ) {
        console.log(`Removing invalid token from DB: ${token}`);
        try {
          await this.notificationRepository.removeFCMToken(token);
        } catch (dbErr) {
          console.error("Failed to remove invalid token from DB:", dbErr);
        }
      }
    }
  }

  async notifyPartnerIfTokenExists(partnerId: string): Promise<void> {
    const token = await this.getFCMToken(partnerId);
    if (!token) return;

    await this.sendDataMessage(token, {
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
    const token = await this.getFCMToken(partnerId);
    if (!token) return;

    await this.sendDataMessage(token, {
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
    const token = await this.getFCMToken(partnerId);
    if (!token) return;

    await this.sendDataMessage(token, {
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
    const token = await this.getFCMToken(partnerId);
    if (!token) return;

    await this.sendDataMessage(token, {
      type: "PRO_UNLOCKED",
      title: "LoveLetter PRO",
      body: "Your partner unlocked LoveLetter PRO for both of you!",
      pairId,
    });
  }

  async notifyProRevoked(userId: string, pairId: string): Promise<void> {
    const token = await this.getFCMToken(userId);
    if (!token) return;

    await this.sendDataMessage(token, {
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
