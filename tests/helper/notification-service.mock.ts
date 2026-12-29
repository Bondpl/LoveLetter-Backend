import type { NotificationService } from "../../src/NotificationService";

export const CreateMockNotificationService =
  (): jest.Mocked<NotificationService> =>
    ({
      notifyPartnerIfTokenExists: jest.fn(),
      notifyPartnerJoined: jest.fn(),
      notifyPartnerDisconnect: jest.fn(),
      notifyPartnerProUnlocked: jest.fn(),
      notifyProRevoked: jest.fn(),
      saveFCMToken: jest.fn(),
      getFCMToken: jest.fn(),
      clearFCMToken: jest.fn(),
    }) as unknown as jest.Mocked<NotificationService>;
