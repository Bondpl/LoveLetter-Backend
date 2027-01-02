import { AuthRepository } from "../../src/auth/AuthRepository";
import {
  AsPool,
  AsPoolClient,
  CreateMockPool,
  CreateQueryResult,
  MockPool,
} from "../helper/pool.mock";
import {
  CreateDefaultPairRow,
  DEFAULT_PAIR_CODE,
  DEFAULT_PAIR_ID,
  DEFAULT_USER1_ID,
  DEFAULT_USER2_ID,
} from "../helper/pair-row";

const PUBLIC_KEY = "public-key-of-user";
const TOKEN_VERSION = 4;
const AFFECTED_ROWS = 3;

describe("AuthRepository", () => {
  let repository: AuthRepository;
  let mockPool: MockPool;
  let mockClient: MockPool;

  beforeEach(() => {
    jest.resetAllMocks();

    mockPool = CreateMockPool();
    mockClient = CreateMockPool();
    mockPool.query.mockResolvedValue(CreateQueryResult([]));
    mockClient.query.mockResolvedValue(CreateQueryResult([]));

    repository = new AuthRepository(AsPool(mockPool));
  });

  describe("query executor", () => {
    const callsWithClient: Array<
      [string, (target: AuthRepository, client?: ReturnType<typeof AsPoolClient>) => Promise<unknown>]
    > = [
      ["createUser", (target, client) => target.createUser(PUBLIC_KEY, "device-hash", client)],
      [
        "createPair",
        (target, client) =>
          target.createPair(DEFAULT_USER1_ID, DEFAULT_PAIR_CODE, client),
      ],
      ["cleanupExpiredPairs", (target, client) => target.cleanupExpiredPairs(client)],
      [
        "joinPair",
        (target, client) =>
          target.joinPair(DEFAULT_PAIR_ID, DEFAULT_USER2_ID, client),
      ],
      [
        "incrementTokenVersion",
        (target, client) => target.incrementTokenVersion(DEFAULT_USER1_ID, client),
      ],
    ];

    beforeEach(() => {
      mockPool.query.mockResolvedValue(CreateQueryResult([{ id: "row-id" }]));
      mockClient.query.mockResolvedValue(CreateQueryResult([{ id: "row-id" }]));
    });

    test.each(callsWithClient)(
      "When %s is given a transaction client then the query runs on that client",
      async (_name, call) => {
        // Arrange
        const client = AsPoolClient(mockClient);

        // Act
        await call(repository, client);

        // Assert
        expect(mockClient.query).toHaveBeenCalled();
        expect(mockPool.query).not.toHaveBeenCalled();
      },
    );

    test.each(callsWithClient)(
      "When %s is given no transaction client then the query runs on the pool",
      async (_name, call) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        await call(repository);

        // Assert
        expect(mockPool.query).toHaveBeenCalled();
        expect(mockClient.query).not.toHaveBeenCalled();
      },
    );
  });

  describe("createUser", () => {
    test("When user is created then the generated id is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ id: DEFAULT_USER1_ID }]));

      // Act
      const result = await repository.createUser(PUBLIC_KEY, "device-hash");

      // Assert
      expect(result).toStrictEqual(DEFAULT_USER1_ID);
    });

    test("When user is created then the public key and the device are stored", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ id: DEFAULT_USER1_ID }]));

      // Act
      await repository.createUser(PUBLIC_KEY, "device-hash");

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO users"),
        [PUBLIC_KEY, "device-hash"],
      );
    });
  });

  describe("createPair", () => {
    test("When pair is created then the generated id is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ id: DEFAULT_PAIR_ID }]));

      // Act
      const result = await repository.createPair(DEFAULT_USER1_ID, DEFAULT_PAIR_CODE);

      // Assert
      expect(result).toStrictEqual(DEFAULT_PAIR_ID);
    });

    test("When pair is created then the first user and the pair code are stored", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ id: DEFAULT_PAIR_ID }]));

      // Act
      await repository.createPair(DEFAULT_USER1_ID, DEFAULT_PAIR_CODE);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO pairs"),
        [DEFAULT_USER1_ID, DEFAULT_PAIR_CODE],
      );
    });
  });

  describe("cleanupExpiredPairs", () => {
    test("When pairs are expired then the number of affected rows is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([], AFFECTED_ROWS));

      // Act
      const result = await repository.cleanupExpiredPairs();

      // Assert
      expect(result).toStrictEqual(AFFECTED_ROWS);
    });

    test("When the driver reports no row count then zero is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([], null));

      // Act
      const result = await repository.cleanupExpiredPairs();

      // Assert
      expect(result).toStrictEqual(0);
    });
  });

  describe("findPairByCode", () => {
    test("When an open pair has the code then it is returned", async () => {
      // Arrange
      const pair = CreateDefaultPairRow();
      mockPool.query.mockResolvedValue(CreateQueryResult([pair]));

      // Act
      const result = await repository.findPairByCode(DEFAULT_PAIR_CODE);

      // Assert
      expect(result).toStrictEqual(pair);
    });

    test("When no open pair has the code then null is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.findPairByCode(DEFAULT_PAIR_CODE);

      // Assert
      expect(result).toBeNull();
    });

    test("When looking for a pair then the code is passed as a query parameter", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.findPairByCode(DEFAULT_PAIR_CODE);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("pair_code = $1"),
        [DEFAULT_PAIR_CODE],
      );
    });
  });

  describe("joinPair", () => {
    test.each([
      [1, true],
      [AFFECTED_ROWS, true],
      [0, false],
      [null, false],
    ])(
      "When %p rows are updated then the join result is %p",
      async (rowCount, expected) => {
        // Arrange
        mockPool.query.mockResolvedValue(CreateQueryResult([], rowCount));

        // Act
        const result = await repository.joinPair(DEFAULT_PAIR_ID, DEFAULT_USER2_ID);

        // Assert
        expect(result).toStrictEqual(expected);
      },
    );

    test("When joining then the pair id and the second user are passed as query parameters", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.joinPair(DEFAULT_PAIR_ID, DEFAULT_USER2_ID);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("UPDATE pairs"),
        [DEFAULT_PAIR_ID, DEFAULT_USER2_ID],
      );
    });
  });

  describe("findPairByUserId", () => {
    test("When user has an active pair then it is returned", async () => {
      // Arrange
      const pair = CreateDefaultPairRow();
      mockPool.query.mockResolvedValue(CreateQueryResult([pair]));

      // Act
      const result = await repository.findPairByUserId(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(pair);
    });

    test("When user has no active pair then null is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.findPairByUserId(DEFAULT_USER1_ID);

      // Assert
      expect(result).toBeNull();
    });
  });

  describe("leavePair", () => {
    test("When user has no active pair then no partner and no pair are returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ partnerId: null, pairId: null });
    });

    test.each([
      ["first", DEFAULT_USER1_ID, DEFAULT_USER2_ID],
      ["second", DEFAULT_USER2_ID, DEFAULT_USER1_ID],
    ])(
      "When the %s user leaves then the other user is returned as the partner",
      async (_position, leavingUserId, expectedPartnerId) => {
        // Arrange
        mockPool.query.mockResolvedValue(
          CreateQueryResult([
            {
              id: DEFAULT_PAIR_ID,
              user1_id: DEFAULT_USER1_ID,
              user2_id: DEFAULT_USER2_ID,
            },
          ]),
        );

        // Act
        const result = await repository.leavePair(leavingUserId);

        // Assert
        expect(result).toStrictEqual({
          partnerId: expectedPartnerId,
          pairId: DEFAULT_PAIR_ID,
        });
      },
    );

    test("When the pair never had a second user then no partner is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(
        CreateQueryResult([
          { id: DEFAULT_PAIR_ID, user1_id: DEFAULT_USER1_ID, user2_id: null },
        ]),
      );

      // Act
      const result = await repository.leavePair(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ partnerId: null, pairId: DEFAULT_PAIR_ID });
    });
  });

  describe("getTokenVersion", () => {
    test("When user exists then the stored token version is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(
        CreateQueryResult([{ token_version: TOKEN_VERSION }]),
      );

      // Act
      const result = await repository.getTokenVersion(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(TOKEN_VERSION);
    });

    test("When user does not exist then TOKEN_REVOKED with status 401 is thrown", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const error = await repository
        .getTokenVersion(DEFAULT_USER1_ID)
        .catch((e) => e);

      // Assert
      expect(error).toMatchObject({ code: "TOKEN_REVOKED", status: 401 });
    });
  });

  describe("incrementTokenVersion", () => {
    test("When user exists then the new token version is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(
        CreateQueryResult([{ token_version: TOKEN_VERSION + 1 }]),
      );

      // Act
      const result = await repository.incrementTokenVersion(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(TOKEN_VERSION + 1);
    });

    test("When user does not exist then zero is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([]));

      // Act
      const result = await repository.incrementTokenVersion(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(0);
    });
  });

  describe("getUserPublicKey", () => {
    test("When user exists then the public key is returned", async () => {
      // Arrange
      mockPool.query.mockResolvedValue(CreateQueryResult([{ public_key: PUBLIC_KEY }]));

      // Act
      const result = await repository.getUserPublicKey(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual(PUBLIC_KEY);
    });
  });
});
