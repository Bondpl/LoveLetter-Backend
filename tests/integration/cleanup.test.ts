import { S3Client } from "@aws-sdk/client-s3";
import { CleanupService } from "../../src/cleanup/CleanupService";
import {
  closeConnections,
  insertPair,
  insertUser,
  pool,
  resetState,
  selectIds,
} from "./db";

const send = jest.fn();
const service = new CleanupService(pool, { send } as unknown as S3Client);

async function insertDrawing(
  pairId: string,
  senderId: string,
  key: string,
  expiresInHours: number,
): Promise<number> {
  const result = await pool.query(
    `INSERT INTO drawings (pair_id, sender_id, image_url, iv, expires_at)
     VALUES ($1, $2, $3, 'iv', NOW() + make_interval(hours => $4))
     RETURNING id`,
    [pairId, senderId, key, expiresInHours],
  );
  return result.rows[0].id;
}

describe("cleanup", () => {
  beforeEach(async () => {
    send.mockReset();
    await resetState();
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterAll(closeConnections);

  test("When an old pair is active then the pair and its users stay", async () => {
    // Arrange
    const user1 = await insertUser({ createdHoursAgo: 1000 });
    const user2 = await insertUser({ createdHoursAgo: 1000 });
    const pairId = await insertPair(user1, user2, { createdHoursAgo: 1000 });

    // Act
    const outcome = await service.runCleanup();

    // Assert
    expect(outcome).toStrictEqual("completed");
    expect(await selectIds("pairs")).toStrictEqual([pairId]);
    expect(await selectIds("users")).toHaveLength(2);
  });

  test("When a pair code was never used then the pair and the old user are deleted", async () => {
    // Arrange
    const userId = await insertUser({ createdHoursAgo: 25 });
    await insertPair(userId, null, { createdHoursAgo: 25, pairCode: "111111" });

    // Act
    await service.runCleanup();

    // Assert
    expect(await selectIds("pairs")).toStrictEqual([]);
    expect(await selectIds("users")).toStrictEqual([]);
  });

  test("When a pair code is fresh then it stays", async () => {
    // Arrange
    const userId = await insertUser();
    const pairId = await insertPair(userId, null, { pairCode: "222222" });

    // Act
    await service.runCleanup();

    // Assert
    expect(await selectIds("pairs")).toStrictEqual([pairId]);
  });

  test("When drawings expire then only they are deleted from S3 and the database", async () => {
    // Arrange
    const user1 = await insertUser();
    const user2 = await insertUser();
    const pairId = await insertPair(user1, user2);
    await insertDrawing(pairId, user1, "drawings/old", -1);
    const freshId = await insertDrawing(pairId, user1, "drawings/new", 1);

    // Act
    await service.runCleanup();

    // Assert
    expect(await selectIds("drawings")).toStrictEqual([freshId]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].input.Delete.Objects).toStrictEqual([
      { Key: "drawings/old" },
    ]);
  });
});
