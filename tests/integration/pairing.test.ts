import { AuthRepository } from "../../src/auth/AuthRepository";
import { AuthService } from "../../src/auth/AuthService";
import { NotificationRepository } from "../../src/notification/NotificationRepository";
import { TokenCache } from "../../src/util/redisClient";
import { CreateMockNotificationService } from "../helper/notification-service.mock";
import {
  closeConnections,
  getUser,
  insertUser,
  pool,
  redisClient,
  resetState,
  selectIds,
} from "./db";

const service = new AuthService(
  new AuthRepository(pool),
  new TokenCache(redisClient),
  CreateMockNotificationService(),
);

describe("pairing and devices", () => {
  beforeEach(resetState);

  afterAll(closeConnections);

  test("When two people use the same code at once then only one joins", async () => {
    // Arrange
    const { pairCode } = await service.createAnonymousUser("key-1", "device-1");

    // Act
    const results = await Promise.allSettled([
      service.joinPairWithCode(pairCode, "key-2", "device-2"),
      service.joinPairWithCode(pairCode, "key-3", "device-3"),
    ]);

    // Assert
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // The loser's user was rolled back
    expect(await selectIds("users")).toHaveLength(2);
  });

  test("When a device token moves to a new account then the old account loses it", async () => {
    // Arrange
    const notifications = new NotificationRepository(pool);
    const oldUserId = await insertUser();
    const newUserId = await insertUser();
    await notifications.saveFCMToken(oldUserId, "device-token");

    // Act
    await notifications.saveFCMToken(newUserId, "device-token");

    // Assert
    expect((await getUser(oldUserId)).fcm_token).toBeNull();
    expect((await getUser(newUserId)).fcm_token).toStrictEqual("device-token");
  });
});
