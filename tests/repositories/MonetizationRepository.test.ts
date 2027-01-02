jest.mock("../../src/util/dataBaseConnector", () => ({
  withTransaction: jest.fn(),
}));

import { PoolClient } from "pg";
import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import { withTransaction } from "../../src/util/dataBaseConnector";
import {
  DEFAULT_PAIR_ID,
  DEFAULT_USER1_ID,
  DEFAULT_USER2_ID,
} from "../helper/pair-row";
import {
  AsPool,
  AsPoolClient,
  CreateMockPool,
  CreateQueryResult,
  MockPool,
} from "../helper/pool.mock";

const mockWithTransaction = withTransaction as jest.Mock;

const DAILY_LIMIT = 2;
const REWARD_AMOUNT = 3;
const MAX_DAILY_REWARDS = 30;
const AFFECTED_ROWS = 2;
const PRODUCT_ID = "test_pro_product";
const PURCHASE_TOKEN = "purchase-token-1";

describe("MonetizationRepository", () => {
  let repository: MonetizationRepository;
  let mockPool: MockPool;
  let mockTx: MockPool;

  beforeEach(() => {
    jest.resetAllMocks();

    mockPool = CreateMockPool();
    mockTx = CreateMockPool();
    mockPool.query.mockResolvedValue(CreateQueryResult([]));
    mockTx.query.mockResolvedValue(CreateQueryResult([]));
    mockWithTransaction.mockImplementation(
      async (callback: (tx: PoolClient) => unknown) =>
        callback(AsPoolClient(mockTx)),
    );

    repository = new MonetizationRepository(AsPool(mockPool));
  });

  describe("getActivePairForUser", () => {
    test("When user has no active pair then null is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.getActivePairForUser(DEFAULT_USER1_ID);

      // Assert
      expect(result).toBeNull();
    });

    test.each([
      ["first", DEFAULT_USER1_ID, DEFAULT_USER2_ID],
      ["second", DEFAULT_USER2_ID, DEFAULT_USER1_ID],
    ])(
      "When the %s user asks then the other user is returned as the partner",
      async (_position, userId, expectedPartnerId) => {
        // Arrange
        mockPool.query.mockResolvedValue(
          CreateQueryResult([
            {
              id: DEFAULT_PAIR_ID,
              user1_id: DEFAULT_USER1_ID,
              user2_id: DEFAULT_USER2_ID,
              is_pro: true,
            },
          ]),
        );

        // Act
        const result = await repository.getActivePairForUser(userId);

        // Assert
        expect(result).toStrictEqual({
          pairId: DEFAULT_PAIR_ID,
          isPaired: true,
          isPro: true,
          partnerId: expectedPartnerId,
        });
      },
    );

    test("When the pair has no second user then it is reported as not paired without a partner", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(
        CreateQueryResult([
          {
            id: DEFAULT_PAIR_ID,
            user1_id: DEFAULT_USER1_ID,
            user2_id: null,
            is_pro: false,
          },
        ]),
      );

      // Act
      const result = await repository.getActivePairForUser(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({
        pairId: DEFAULT_PAIR_ID,
        isPaired: false,
        isPro: false,
        partnerId: null,
      });
    });

    test.each([
      [true, true],
      [false, false],
      [null, false],
      [undefined, false],
    ])(
      "When the stored pro flag is %p then isPro is %p",
      async (storedFlag, expectedIsPro) => {
        // Arrange
        mockPool.query.mockResolvedValue(
          CreateQueryResult([
            {
              id: DEFAULT_PAIR_ID,
              user1_id: DEFAULT_USER1_ID,
              user2_id: DEFAULT_USER2_ID,
              is_pro: storedFlag,
            },
          ]),
        );

        // Act
        const result = await repository.getActivePairForUser(DEFAULT_USER1_ID);

        // Assert
        expect(result).toStrictEqual(
          expect.objectContaining({ isPro: expectedIsPro }),
        );
      },
    );

    test("When looking for the pair then the user id is passed as a query parameter", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.getActivePairForUser(DEFAULT_USER1_ID);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("FROM pairs"),
        [DEFAULT_USER1_ID],
      );
    });
  });

  describe("getUserQuotaState", () => {
    test("When user does not exist then an empty free quota is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.getUserQuotaState(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({
        dailyFreeUsed: 0,
        adCredits: 0,
        isPro: false,
      });
    });

    test("When user exists then usage, credits and pro status are returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(
        CreateQueryResult([
          { daily_free_used: 1, ad_credits: 4, is_pro: true },
        ]),
      );

      // Act
      const result = await repository.getUserQuotaState(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({
        dailyFreeUsed: 1,
        adCredits: 4,
        isPro: true,
      });
    });

    test.each([
      ["3", 3],
      [-2, 0],
      [null, 0],
      ["abc", 0],
    ])(
      "When the stored usage and credits are %p then %i is reported for both",
      async (stored, expected) => {
        // Arrange
        mockPool.query.mockResolvedValue(
          CreateQueryResult([
            { daily_free_used: stored, ad_credits: stored, is_pro: false },
          ]),
        );

        // Act
        const result = await repository.getUserQuotaState(DEFAULT_USER1_ID);

        // Assert
        expect(result).toStrictEqual({
          dailyFreeUsed: expected,
          adCredits: expected,
          isPro: false,
        });
      },
    );

    test("When looking up the quota then the user id is passed as a query parameter", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.getUserQuotaState(DEFAULT_USER1_ID);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("FROM users u"),
        [DEFAULT_USER1_ID],
      );
    });
  });

  describe("consumeOneSend", () => {
    test.each([
      [1, true],
      [AFFECTED_ROWS, true],
      [0, false],
      [null, false],
    ])(
      "When %p rows are updated then the result is %p",
      async (rowCount, expected) => {
        // Arrange
        mockPool.query.mockResolvedValue(CreateQueryResult([], rowCount));

        // Act
        const result = await repository.consumeOneSend(DEFAULT_USER1_ID, DAILY_LIMIT);

        // Assert
        expect(result).toStrictEqual(expected);
      },
    );

    test("When a send is consumed then the user id and the daily limit are passed as query parameters", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.consumeOneSend(DEFAULT_USER1_ID, DAILY_LIMIT);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE device_quota"),
        [DEFAULT_USER1_ID, DAILY_LIMIT],
      );
    });
  });

  describe("grantAdReward", () => {
    test.each([
      [1, true],
      [AFFECTED_ROWS, true],
      [0, false],
      [null, false],
    ])(
      "When %p rows are updated then the result is %p",
      async (rowCount, expected) => {
        // Arrange
        mockPool.query.mockResolvedValue(CreateQueryResult([], rowCount));

        // Act
        const result = await repository.grantAdReward(
          DEFAULT_USER1_ID,
          REWARD_AMOUNT,
          MAX_DAILY_REWARDS,
        );

        // Assert
        expect(result).toStrictEqual(expected);
      },
    );

    test("When a reward is granted then user, amount and daily maximum are passed as query parameters", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.grantAdReward(DEFAULT_USER1_ID, REWARD_AMOUNT, MAX_DAILY_REWARDS);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE device_quota"),
        [DEFAULT_USER1_ID, REWARD_AMOUNT, MAX_DAILY_REWARDS],
      );
    });
  });

  describe("activateProForPair", () => {
    test("When pro is activated then the purchase is recorded inside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.activateProForPair(
        DEFAULT_PAIR_ID,
        PRODUCT_ID,
        PURCHASE_TOKEN,
        DEFAULT_USER1_ID,
      );

      // Assert
      expect(mockTx.query).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO purchases"),
        [PURCHASE_TOKEN, DEFAULT_PAIR_ID, PRODUCT_ID, DEFAULT_USER1_ID],
      );
    });

    test("When pro is activated then the pair is marked as pro inside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.activateProForPair(
        DEFAULT_PAIR_ID,
        PRODUCT_ID,
        PURCHASE_TOKEN,
        DEFAULT_USER1_ID,
      );

      // Assert
      expect(mockTx.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE pairs SET is_pro = TRUE"),
        [DEFAULT_PAIR_ID],
      );
    });

    test("When pro is activated then the previous pair of the token loses pro before the purchase is moved", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.activateProForPair(
        DEFAULT_PAIR_ID,
        PRODUCT_ID,
        PURCHASE_TOKEN,
        DEFAULT_USER1_ID,
      );

      // Assert
      // Order matters: after the upsert the token no longer points at the old pair.
      expect(mockTx.query).toHaveBeenNthCalledWith(
        1,
        expect.stringContaining("UPDATE pairs SET is_pro = FALSE"),
        [PURCHASE_TOKEN, DEFAULT_PAIR_ID],
      );
    });

    test("When pro is activated then the pool is not used outside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.activateProForPair(
        DEFAULT_PAIR_ID,
        PRODUCT_ID,
        PURCHASE_TOKEN,
        DEFAULT_USER1_ID,
      );

      // Assert
      expect(mockPool.query).not.toHaveBeenCalled();
    });

    test("When recording the purchase fails then the pair is not marked as pro", async () => {
      // Arrange
      mockTx.query.mockImplementation(async (sql: string) => {
        if (sql.includes("INSERT INTO purchases")) {
          throw new Error("database unavailable");
        }
        return CreateQueryResult([]);
      });

      // Act
      await repository
        .activateProForPair(
          DEFAULT_PAIR_ID,
          PRODUCT_ID,
          PURCHASE_TOKEN,
          DEFAULT_USER1_ID,
        )
        .catch((e) => e);

      // Assert
      expect(mockTx.query).not.toHaveBeenCalledWith(
        expect.stringContaining("UPDATE pairs SET is_pro = TRUE"),
        expect.anything(),
      );
    });

    test("When a token is activated again then its voided mark is cleared", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.activateProForPair(
        DEFAULT_PAIR_ID,
        PRODUCT_ID,
        PURCHASE_TOKEN,
        DEFAULT_USER1_ID,
      );

      // Assert
      expect(mockTx.query).toHaveBeenCalledWith(
        expect.stringContaining("voided_at = NULL"),
        [PURCHASE_TOKEN, DEFAULT_PAIR_ID, PRODUCT_ID, DEFAULT_USER1_ID],
      );
    });
  });

  describe("revokeVoidedPurchase", () => {
    let voidedRows: unknown[];
    let pairRows: unknown[];

    beforeEach(() => {
      voidedRows = [{ pair_id: DEFAULT_PAIR_ID }];
      pairRows = [
        {
          id: DEFAULT_PAIR_ID,
          user1_id: DEFAULT_USER1_ID,
          user2_id: DEFAULT_USER2_ID,
        },
      ];
      mockTx.query.mockImplementation(async (sql: string) => {
        if (sql.includes("UPDATE purchases")) return CreateQueryResult(voidedRows);
        if (sql.includes("UPDATE pairs")) return CreateQueryResult(pairRows);
        return CreateQueryResult([]);
      });
    });

    test("When the purchase is voided then both members of the pair are returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(result).toStrictEqual({
        pairId: DEFAULT_PAIR_ID,
        userIds: [DEFAULT_USER1_ID, DEFAULT_USER2_ID],
      });
    });

    test("When the pair has only one member then only that member is returned", async () => {
      // Arrange
      pairRows = [
        { id: DEFAULT_PAIR_ID, user1_id: DEFAULT_USER1_ID, user2_id: null },
      ];

      // Act
      const result = await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(result?.userIds).toStrictEqual([DEFAULT_USER1_ID]);
    });

    test("When the purchase is voided then only a not yet voided purchase is marked", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(mockTx.query).toHaveBeenNthCalledWith(
        1,
        expect.stringMatching(/voided_at = CURRENT_TIMESTAMP[\s\S]*voided_at IS NULL/),
        [PURCHASE_TOKEN],
      );
    });

    test("When the purchase is voided then the pair loses pro unless it has another valid purchase", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(mockTx.query).toHaveBeenNthCalledWith(
        2,
        expect.stringMatching(
          /is_pro = FALSE[\s\S]*NOT EXISTS[\s\S]*voided_at IS NULL/,
        ),
        [DEFAULT_PAIR_ID],
      );
    });

    test("When the token is unknown or already voided then null is returned", async () => {
      // Arrange
      voidedRows = [];

      // Act
      const result = await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(result).toBeNull();
    });

    test("When the token is unknown or already voided then the pair is not touched", async () => {
      // Arrange
      voidedRows = [];

      // Act
      await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(mockTx.query).toHaveBeenCalledTimes(1);
    });

    test("When the purchase is not attached to a pair then null is returned", async () => {
      // Arrange
      voidedRows = [{ pair_id: null }];

      // Act
      const result = await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(result).toBeNull();
    });

    test("When the pair keeps pro thanks to another purchase then null is returned", async () => {
      // Arrange
      pairRows = [];

      // Act
      const result = await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(result).toBeNull();
    });

    test("When the purchase is voided then the pool is not used outside the transaction", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.revokeVoidedPurchase(PURCHASE_TOKEN);

      // Assert
      expect(mockPool.query).not.toHaveBeenCalled();
    });
  });
});
