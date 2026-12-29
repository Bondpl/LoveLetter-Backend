jest.mock("@aws-sdk/s3-request-presigner", () => ({
  getSignedUrl: jest.fn(),
}));
jest.mock("../../src/util/s3Client", () => ({ s3Client: {} }));
jest.mock("../../src/util/dataBaseConnector", () => ({
  withTransaction: jest.fn(),
}));

import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DrawingRepository } from "../../src/drawing/DrawingRepository";
import { ErrorCode } from "../../src/util/appError";
import { withTransaction } from "../../src/util/dataBaseConnector";
import {
  AsPool,
  CreateMockPool,
  CreateQueryResult,
  MockPool,
} from "../helper/pool.mock";
import {
  AsS3Client,
  CreateMockS3Client,
  MockS3Client,
} from "../helper/s3-client.mock";
import {
  DEFAULT_PAIR_ID,
  DEFAULT_USER1_ID,
  DEFAULT_USER2_ID,
} from "../helper/pair-row";

const mockGetSignedUrl = getSignedUrl as jest.Mock;

const FROZEN_NOW_MS = new Date("2026-05-01T00:00:00Z").getTime();
const BUCKET_NAME = "test-bucket";
const PRESIGNED_URL = "https://test-bucket.example/presigned";
const SIGNED_URL_TTL_SECONDS = 60;
const MAX_DRAWING_SIZE_BYTES = 5 * 1024 * 1024;
const FILE_KEY = `drawings/${DEFAULT_PAIR_ID}/${FROZEN_NOW_MS}.png`;
const IV = "initialization-vector";
const IMAGE_URL = "https://cdn.example/drawing.png";

const ENV_NAMES = ["S3_BUCKET_NAME", "S3_ENDPOINT", "S3_REGION"] as const;

describe("DrawingRepository", () => {
  let repository: DrawingRepository;
  let mockPool: MockPool;
  let mockS3Client: MockS3Client;
  let pairRows: unknown[];
  let drawingRows: unknown[];
  const originalEnv: Record<string, string | undefined> = {};

  const sentCommandNames = (): string[] =>
    mockS3Client.send.mock.calls.map(([command]) => command.constructor.name);

  beforeAll(() => {
    ENV_NAMES.forEach((name) => {
      originalEnv[name] = process.env[name];
    });
  });

  afterAll(() => {
    ENV_NAMES.forEach((name) => {
      if (originalEnv[name] === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = originalEnv[name];
      }
    });
  });

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: FROZEN_NOW_MS });
    jest.spyOn(console, "error").mockImplementation(() => {});
    process.env.S3_BUCKET_NAME = BUCKET_NAME;
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_REGION;

    pairRows = [
      {
        id: DEFAULT_PAIR_ID,
        user1_id: DEFAULT_USER1_ID,
        user2_id: DEFAULT_USER2_ID,
      },
    ];
    drawingRows = [];

    mockPool = CreateMockPool();
    mockPool.query.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM pairs")) return CreateQueryResult(pairRows);
      if (sql.includes("FROM drawings")) return CreateQueryResult(drawingRows);
      return CreateQueryResult([]);
    });
    // The transaction client is the same mock, so statements are recorded once.
    (withTransaction as jest.Mock).mockImplementation(
      async (callback: (tx: unknown) => unknown) => callback(mockPool),
    );
    mockS3Client = CreateMockS3Client();
    mockS3Client.send.mockResolvedValue({ ContentLength: 1 });
    mockGetSignedUrl.mockResolvedValue(PRESIGNED_URL);

    repository = new DrawingRepository(AsPool(mockPool), AsS3Client(mockS3Client));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe("sendSignedUrl", () => {
    test("When sender is in an active pair then the signed url and the file key are returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const result = await repository.sendSignedUrl(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ S3URL: PRESIGNED_URL, filekey: FILE_KEY });
    });

    test("When sender is in an active pair then the upload url is signed for the png of that pair", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.sendSignedUrl(DEFAULT_USER1_ID);

      // Assert
      expect(mockGetSignedUrl.mock.calls[0]![1].input).toStrictEqual({
        Bucket: BUCKET_NAME,
        Key: FILE_KEY,
        ContentType: "image/png",
      });
    });

    test("When sender is in an active pair then the signed url expires after one minute", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.sendSignedUrl(DEFAULT_USER1_ID);

      // Assert
      expect(mockGetSignedUrl.mock.calls[0]![2]).toStrictEqual({
        expiresIn: SIGNED_URL_TTL_SECONDS,
      });
    });

    test("When sender is not in an active pair then NOT_IN_PAIR error with status 403 is thrown", async () => {
      // Arrange
      pairRows = [];

      // Act
      const error = await repository.sendSignedUrl(DEFAULT_USER1_ID).catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.NOT_IN_PAIR);
      expect(error.status).toStrictEqual(403);
    });

    test("When sender is not in an active pair then no url is signed", async () => {
      // Arrange
      pairRows = [];

      // Act
      await repository.sendSignedUrl(DEFAULT_USER1_ID).catch((e) => e);

      // Assert
      expect(mockGetSignedUrl).not.toHaveBeenCalled();
    });
  });

  describe("confirmDrawing", () => {
    test("When sender is not in an active pair then NOT_IN_PAIR error with status 403 is thrown", async () => {
      // Arrange
      pairRows = [];

      // Act
      const error = await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.NOT_IN_PAIR);
      expect(error.status).toStrictEqual(403);
    });

    test.each([
      ["a file of another pair", "drawings/pair-9999/1.png"],
      ["a path outside drawings", `other/${DEFAULT_PAIR_ID}/1.png`],
      ["a key without the pair folder separator", `drawings/${DEFAULT_PAIR_ID}1.png`],
    ])(
      "When the file key is %s then INVALID_FILE_KEY error with status 400 is thrown",
      async (_label, fileKey) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const error = await repository
          .confirmDrawing(DEFAULT_USER1_ID, fileKey, IV)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.INVALID_FILE_KEY);
        expect(error.status).toStrictEqual(400);
      },
    );

    test("When the file key is invalid then storage is not asked about the file", async () => {
      // Arrange
      const foreignKey = "drawings/pair-9999/1.png";

      // Act
      await repository.confirmDrawing(DEFAULT_USER1_ID, foreignKey, IV).catch((e) => e);

      // Assert
      expect(mockS3Client.send).not.toHaveBeenCalled();
    });

    test.each([
      ["a NotFound error", { name: "NotFound" }],
      ["a 404 response", { $metadata: { httpStatusCode: 404 } }],
    ])(
      "When storage reports %s then FILE_NOT_FOUND error with status 400 is thrown",
      async (_label, storageError) => {
        // Arrange
        mockS3Client.send.mockRejectedValue(
          Object.assign(new Error("head failed"), storageError),
        );

        // Act
        const error = await repository
          .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV)
          .catch((e) => e);

        // Assert
        expect(error.code).toStrictEqual(ErrorCode.FILE_NOT_FOUND);
        expect(error.status).toStrictEqual(400);
      },
    );

    test("When storage fails with another error then that error is thrown", async () => {
      // Arrange
      const storageError = new Error("storage unavailable");
      mockS3Client.send.mockRejectedValue(storageError);

      // Act
      const error = await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(error).toStrictEqual(storageError);
    });

    test("When the file is larger than the limit then FILE_TOO_LARGE error with status 400 is thrown", async () => {
      // Arrange
      mockS3Client.send.mockResolvedValue({
        ContentLength: MAX_DRAWING_SIZE_BYTES + 1,
      });

      // Act
      const error = await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.FILE_TOO_LARGE);
      expect(error.status).toStrictEqual(400);
    });

    test("When the file is larger than the limit then it is deleted from storage", async () => {
      // Arrange
      mockS3Client.send.mockResolvedValue({
        ContentLength: MAX_DRAWING_SIZE_BYTES + 1,
      });

      // Act
      await repository.confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV).catch((e) => e);

      // Assert
      expect(sentCommandNames()).toStrictEqual([
        "HeadObjectCommand",
        "DeleteObjectCommand",
      ]);
    });

    test("When deleting the oversized file fails then FILE_TOO_LARGE is still thrown", async () => {
      // Arrange
      mockS3Client.send.mockImplementation(async (command) => {
        if (command.constructor.name === "DeleteObjectCommand") {
          throw new Error("delete failed");
        }
        return { ContentLength: MAX_DRAWING_SIZE_BYTES + 1 };
      });

      // Act
      const error = await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV)
        .catch((e) => e);

      // Assert
      expect(error.code).toStrictEqual(ErrorCode.FILE_TOO_LARGE);
    });

    test.each([[MAX_DRAWING_SIZE_BYTES], [undefined]])(
      "When the file size is %p then the drawing is stored",
      async (contentLength) => {
        // Arrange
        mockS3Client.send.mockResolvedValue({ ContentLength: contentLength });

        // Act
        const result = await repository.confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV);

        // Assert
        expect(result).toStrictEqual({ partnerId: DEFAULT_USER2_ID, alreadyConfirmed: false });
      },
    );

    test.each([
      ["first", DEFAULT_USER1_ID, DEFAULT_USER2_ID],
      ["second", DEFAULT_USER2_ID, DEFAULT_USER1_ID],
    ])(
      "When the %s user sends a drawing then the other user is returned as the partner",
      async (_position, senderId, expectedPartnerId) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await repository.confirmDrawing(senderId, FILE_KEY, IV);

        // Assert
        expect(result).toStrictEqual({ partnerId: expectedPartnerId, alreadyConfirmed: false });
      },
    );

    test.each([
      [
        "a custom endpoint is configured",
        "http://minio:9000",
        undefined,
        `http://minio:9000/${BUCKET_NAME}/${FILE_KEY}`,
      ],
      [
        "a region is configured",
        undefined,
        "eu-west-1",
        `https://${BUCKET_NAME}.s3.eu-west-1.amazonaws.com/${FILE_KEY}`,
      ],
      [
        "no endpoint and no region are configured",
        undefined,
        undefined,
        `https://${BUCKET_NAME}.s3.us-east-1.amazonaws.com/${FILE_KEY}`,
      ],
    ])(
      "When %s then the stored image url is built accordingly",
      async (_label, endpoint, region, expectedImageUrl) => {
        // Arrange
        if (endpoint) process.env.S3_ENDPOINT = endpoint;
        if (region) process.env.S3_REGION = region;

        // Act
        await repository.confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV);

        // Assert
        expect(mockPool.query).toHaveBeenCalledWith(
          expect.stringContaining("INSERT INTO drawings"),
          [DEFAULT_PAIR_ID, DEFAULT_USER1_ID, expectedImageUrl, IV],
        );
      },
    );

    test("When a before-insert hook is given then it runs before the drawing is stored", async () => {
      // Arrange
      const storedStatementsSeenByHook: boolean[] = [];
      const beforeInsert = jest.fn(async () => {
        storedStatementsSeenByHook.push(
          mockPool.query.mock.calls.some(([sql]) =>
            String(sql).includes("INSERT INTO drawings"),
          ),
        );
      });

      // Act
      await repository.confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV, beforeInsert);

      // Assert
      expect(storedStatementsSeenByHook).toStrictEqual([false]);
    });

    test("When the before-insert hook fails then its error is thrown", async () => {
      // Arrange
      const hookError = new Error("quota exhausted");
      const beforeInsert = jest.fn().mockRejectedValue(hookError);

      // Act
      const error = await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV, beforeInsert)
        .catch((e) => e);

      // Assert
      expect(error).toStrictEqual(hookError);
    });

    test("When the before-insert hook fails then the drawing is not stored", async () => {
      // Arrange
      const beforeInsert = jest.fn().mockRejectedValue(new Error("quota exhausted"));

      // Act
      await repository
        .confirmDrawing(DEFAULT_USER1_ID, FILE_KEY, IV, beforeInsert)
        .catch((e) => e);

      // Assert
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO drawings"),
        expect.anything(),
      );
    });
  });

  describe("confirmDrawing repeated for the same file", () => {
    test("When the drawing is already stored then nothing is consumed or inserted", async () => {
      // Arrange
      drawingRows = [{}];
      const beforeInsert = jest.fn();

      // Act
      const result = await repository.confirmDrawing(
        DEFAULT_USER1_ID,
        FILE_KEY,
        IV,
        beforeInsert,
      );

      // Assert
      expect(result.alreadyConfirmed).toStrictEqual(true);
      expect(beforeInsert).not.toHaveBeenCalled();
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO drawings"),
        expect.anything(),
      );
    });
  });

  describe("getLatestDrawing", () => {
    test("When user has no active pair then null is returned", async () => {
      // Arrange
      pairRows = [];

      // Act
      const result = await repository.getLatestDrawing(DEFAULT_USER1_ID);

      // Assert
      expect(result).toBeNull();
    });

    test("When the partner has no unexpired drawing then null is returned", async () => {
      // Arrange
      drawingRows = [];

      // Act
      const result = await repository.getLatestDrawing(DEFAULT_USER1_ID);

      // Assert
      expect(result).toBeNull();
    });

    test("When the partner has a drawing then its image url and iv are returned", async () => {
      // Arrange
      drawingRows = [{ image_url: IMAGE_URL, iv: IV }];

      // Act
      const result = await repository.getLatestDrawing(DEFAULT_USER1_ID);

      // Assert
      expect(result).toStrictEqual({ imageUrl: IMAGE_URL, iv: IV });
    });

    test("When looking for the latest drawing then drawings of the user are excluded", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await repository.getLatestDrawing(DEFAULT_USER1_ID);

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("sender_id != $2"),
        [DEFAULT_PAIR_ID, DEFAULT_USER1_ID],
      );
    });
  });

  describe("getPartnerId", () => {
    test("When user has no active pair then null is returned", async () => {
      // Arrange
      pairRows = [];

      // Act
      const result = await repository.getPartnerId(DEFAULT_USER1_ID);

      // Assert
      expect(result).toBeNull();
    });

    test.each([
      ["first", DEFAULT_USER1_ID, DEFAULT_USER2_ID],
      ["second", DEFAULT_USER2_ID, DEFAULT_USER1_ID],
    ])(
      "When the %s user asks then the other user is returned",
      async (_position, userId, expectedPartnerId) => {
        // Arrange
        // (default mocks from beforeEach)

        // Act
        const result = await repository.getPartnerId(userId);

        // Assert
        expect(result).toStrictEqual(expectedPartnerId);
      },
    );
  });
});
