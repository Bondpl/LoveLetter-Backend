import { CleanupService } from "../../src/cleanup/CleanupService";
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

const FROZEN_NOW_MS = new Date("2026-05-01T00:00:00Z").getTime();
const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const INITIAL_RUN_DELAY_MS = 15 * SECOND_MS;
const SCHEDULER_INTERVAL_MS = HOUR_MS;
const S3_DELETE_BATCH_LIMIT = 1000;
const BUCKET_NAME = "test-bucket";
const TRANSIENT_ERROR_CASES: Array<[string, string | undefined]> = [
  ["Connection terminated due to connection timeout", undefined],
  ["query read timeout", undefined],
  ["error with code 57P01", "57P01"],
  ["error with code 08006", "08006"],
  ["error with code 08003", "08003"],
];

const buildImageUrl = (key: string): string =>
  `https://${BUCKET_NAME}.s3.us-east-1.amazonaws.com/${key}`;

const createDrawingRow = (id: number) => ({
  id,
  image_url: buildImageUrl(`drawings/pair-0001/${id}.png`),
});

describe("CleanupService", () => {
  let service: CleanupService;
  let mockPool: MockPool;
  let mockS3Client: MockS3Client;
  let expiredDrawingRows: Array<{ id: number; image_url: string }>;
  let pairUpdateRuns: number;
  const originalBucketName = process.env.S3_BUCKET_NAME;

  const countStatements = (fragment: string): number =>
    mockPool.query.mock.calls.filter(([sql]) => String(sql).includes(fragment))
      .length;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers({ now: FROZEN_NOW_MS });
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    process.env.S3_BUCKET_NAME = BUCKET_NAME;

    expiredDrawingRows = [];
    pairUpdateRuns = 0;
    mockPool = CreateMockPool();
    mockPool.query.mockImplementation(async (sql: string) => {
      if (sql.includes("UPDATE pairs")) {
        pairUpdateRuns += 1;
      }
      if (sql.includes("SELECT id, image_url FROM drawings")) {
        return CreateQueryResult(expiredDrawingRows);
      }
      return CreateQueryResult([]);
    });
    mockS3Client = CreateMockS3Client();
    mockS3Client.send.mockResolvedValue({});

    service = new CleanupService(AsPool(mockPool), AsS3Client(mockS3Client));
  });

  afterEach(() => {
    service.stopScheduler();
    jest.useRealTimers();
  });

  afterAll(() => {
    process.env.S3_BUCKET_NAME = originalBucketName;
  });

  describe("runCleanup", () => {
    test.each([
      ["UPDATE pairs"],
      ["DELETE FROM pairs"],
      ["SELECT id, image_url FROM drawings"],
      ["DELETE FROM users"],
    ])("When cleanup runs then statement %p is executed", async (fragment) => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining(fragment));
    });

    test("When there are no expired drawings then no drawing records are deleted", async () => {
      // Arrange
      expiredDrawingRows = [];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM drawings"),
        expect.anything(),
      );
    });

    test("When there are no expired drawings then storage is not touched", async () => {
      // Arrange
      expiredDrawingRows = [];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockS3Client.send).not.toHaveBeenCalled();
    });

    test("When drawings are expired then their records are deleted by id", async () => {
      // Arrange
      expiredDrawingRows = [createDrawingRow(1), createDrawingRow(2)];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM drawings"),
        [[1, 2]],
      );
    });

    test("When drawings are expired then their files are deleted from storage", async () => {
      // Arrange
      expiredDrawingRows = [createDrawingRow(1), createDrawingRow(2)];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockS3Client.send.mock.calls[0]![0].input).toStrictEqual({
        Bucket: BUCKET_NAME,
        Delete: {
          Objects: [
            { Key: "drawings/pair-0001/1.png" },
            { Key: "drawings/pair-0001/2.png" },
          ],
        },
      });
    });

    test("When more drawings are expired than one storage batch holds then files are deleted in batches", async () => {
      // Arrange
      expiredDrawingRows = Array.from(
        { length: S3_DELETE_BATCH_LIMIT + 1 },
        (_, index) => createDrawingRow(index + 1),
      );

      // Act
      await service.runCleanup();

      // Assert
      expect(
        mockS3Client.send.mock.calls.map(
          ([command]) => command.input.Delete.Objects.length,
        ),
      ).toStrictEqual([S3_DELETE_BATCH_LIMIT, 1]);
    });

    test("When a drawing url has no drawings path then its record is deleted without a storage call", async () => {
      // Arrange
      expiredDrawingRows = [{ id: 7, image_url: "https://cdn.example/legacy.png" }];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockS3Client.send).not.toHaveBeenCalled();
    });

    test("When a drawing url has no drawings path then its record is still deleted", async () => {
      // Arrange
      expiredDrawingRows = [{ id: 7, image_url: "https://cdn.example/legacy.png" }];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM drawings"),
        [[7]],
      );
    });

    test("When the bucket is not configured then storage is not touched", async () => {
      // Arrange
      delete process.env.S3_BUCKET_NAME;
      expiredDrawingRows = [createDrawingRow(1)];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockS3Client.send).not.toHaveBeenCalled();
    });

    test("When the bucket is not configured then drawing records are still deleted", async () => {
      // Arrange
      delete process.env.S3_BUCKET_NAME;
      expiredDrawingRows = [createDrawingRow(1)];

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM drawings"),
        [[1]],
      );
    });

    test("When storage deletion fails then drawing records are kept for the next run", async () => {
      // Arrange
      expiredDrawingRows = [createDrawingRow(1)];
      mockS3Client.send.mockRejectedValue(new Error("access denied"));

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).not.toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM drawings"),
        expect.anything(),
      );
    });

    test("When a statement fails with a non-transient error then the cleanup stops and logs the error", async () => {
      // Arrange
      const syntaxError = new Error("syntax error at or near");
      mockPool.query.mockRejectedValue(syntaxError);

      // Act
      await service.runCleanup();

      // Assert
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Error during automated cleanup"),
        syntaxError,
      );
    });

    test.each(TRANSIENT_ERROR_CASES)(
      "When a statement fails with transient error %p then the cleanup is retried and completes",
      async (message, code) => {
        // Arrange
        let remainingFailures = 1;
        expiredDrawingRows = [createDrawingRow(1)];
        mockPool.query.mockImplementation(async (sql: string) => {
          if (sql.includes("UPDATE pairs") && remainingFailures > 0) {
            remainingFailures -= 1;
            throw Object.assign(new Error(message), { code });
          }
          if (sql.includes("SELECT id, image_url FROM drawings")) {
            return CreateQueryResult(expiredDrawingRows);
          }
          return CreateQueryResult([]);
        });

        // Act
        await Promise.all([service.runCleanup(), jest.runAllTimersAsync()]);

        // Assert
        expect(mockPool.query).toHaveBeenCalledWith(
          expect.stringContaining("DELETE FROM drawings"),
          [[1]],
        );
      },
    );

    test("When a transient error persists then the cleanup gives up and logs the error", async () => {
      // Arrange
      const transientError = new Error("Connection terminated unexpectedly");
      mockPool.query.mockRejectedValue(transientError);

      // Act
      await Promise.all([service.runCleanup(), jest.runAllTimersAsync()]);

      // Assert
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining("Error during automated cleanup"),
        transientError,
      );
    });

    test("When a cleanup run finishes after a failure then the next run is allowed", async () => {
      // Arrange
      mockPool.query.mockRejectedValueOnce(new Error("syntax error"));
      await service.runCleanup();
      mockPool.query.mockImplementation(async () => CreateQueryResult([]));

      // Act
      await service.runCleanup();

      // Assert
      expect(mockPool.query).toHaveBeenCalledWith(
        expect.stringContaining("DELETE FROM users"));
    });

    test("When cleanup finishes without errors then completed is returned", async () => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      const outcome = await service.runCleanup();

      // Assert
      expect(outcome).toStrictEqual("completed");
    });

    test("When cleanup fails then failed is returned instead of an exception", async () => {
      // Arrange
      mockPool.query.mockRejectedValue(new Error("syntax error"));

      // Act
      const outcome = await service.runCleanup();

      // Assert
      expect(outcome).toStrictEqual("failed");
    });

    test("When another cleanup is still running then skipped is returned", async () => {
      // Arrange
      let release: () => void = () => {};
      mockPool.query.mockImplementationOnce(
        () => new Promise((resolve) => (release = () => resolve(CreateQueryResult([])))),
      );
      const firstRun = service.runCleanup();

      // Act
      const outcome = await service.runCleanup();

      // Assert
      expect(outcome).toStrictEqual("skipped");
      release();
      await firstRun;
    });
  });

  describe("startScheduler", () => {
    test("When scheduler starts then the first cleanup runs after the initial delay", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);

      // Act
      await jest.advanceTimersByTimeAsync(INITIAL_RUN_DELAY_MS);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(1);
    });

    test("When scheduler starts then no cleanup runs before the initial delay", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);

      // Act
      await jest.advanceTimersByTimeAsync(INITIAL_RUN_DELAY_MS - 1);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(0);
    });

    test("When the interval elapses then another cleanup runs", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);

      // Act
      await jest.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(2);
    });

    test("When scheduler is started twice then cleanups are not duplicated", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);
      service.startScheduler(SCHEDULER_INTERVAL_MS);

      // Act
      await jest.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(2);
    });
  });

  describe("stopScheduler", () => {
    test("When scheduler is stopped then no further interval cleanups run", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);
      await jest.advanceTimersByTimeAsync(INITIAL_RUN_DELAY_MS);
      service.stopScheduler();

      // Act
      await jest.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS * 3);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(1);
    });

    test("When scheduler is stopped and started again then interval cleanups resume", async () => {
      // Arrange
      service.startScheduler(SCHEDULER_INTERVAL_MS);
      await jest.advanceTimersByTimeAsync(INITIAL_RUN_DELAY_MS);
      service.stopScheduler();
      service.startScheduler(SCHEDULER_INTERVAL_MS);

      // Act
      await jest.advanceTimersByTimeAsync(SCHEDULER_INTERVAL_MS);

      // Assert
      expect(pairUpdateRuns).toStrictEqual(3);
    });
  });
});
