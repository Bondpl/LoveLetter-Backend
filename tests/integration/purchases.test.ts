import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import {
  closeConnections,
  insertPair,
  insertUser,
  isPro,
  pool,
  resetState,
} from "./db";

const PRODUCT = "loveletter_pro_lifetime";
const repository = new MonetizationRepository(pool);

describe("PRO purchases", () => {
  let buyerId: string;
  let partnerId: string;
  let pairId: string;

  beforeEach(async () => {
    await resetState();
    buyerId = await insertUser();
    partnerId = await insertUser();
    pairId = await insertPair(buyerId, partnerId);
  });

  afterAll(closeConnections);

  test("When a token is used by another pair then PRO moves to that pair", async () => {
    // Arrange
    await repository.activateProForPair(pairId, PRODUCT, "token-1", buyerId);
    const otherUserId = await insertUser();
    const otherPairId = await insertPair(otherUserId, await insertUser());

    // Act
    await repository.activateProForPair(otherPairId, PRODUCT, "token-1", otherUserId);

    // Assert
    expect(await isPro(pairId)).toStrictEqual(false);
    expect(await isPro(otherPairId)).toStrictEqual(true);
  });

  test("When a purchase is voided then both users lose PRO once", async () => {
    // Arrange
    await repository.activateProForPair(pairId, PRODUCT, "token-1", buyerId);

    // Act
    const first = await repository.revokeVoidedPurchase("token-1");
    const second = await repository.revokeVoidedPurchase("token-1");

    // Assert
    expect(first).toStrictEqual({ pairId, userIds: [buyerId, partnerId] });
    expect(second).toBeNull();
    expect(await isPro(pairId)).toStrictEqual(false);
  });

  test("When the pair has a second purchase then voiding one keeps PRO", async () => {
    // Arrange
    await repository.activateProForPair(pairId, PRODUCT, "token-1", buyerId);
    await repository.activateProForPair(pairId, PRODUCT, "token-2", partnerId);

    // Act
    const revoked = await repository.revokeVoidedPurchase("token-1");

    // Assert
    expect(revoked).toBeNull();
    expect(await isPro(pairId)).toStrictEqual(true);
  });
});
