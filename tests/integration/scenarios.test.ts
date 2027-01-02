import { S3Client } from "@aws-sdk/client-s3";
import { AuthRepository } from "../../src/auth/AuthRepository";
import { AuthService } from "../../src/auth/AuthService";
import { CleanupService } from "../../src/cleanup/CleanupService";
import { DrawingRepository } from "../../src/drawing/DrawingRepository";
import { DrawingService } from "../../src/drawing/DrawingService";
import { readyMiddleware } from "../../src/middleware/auth";
import { MonetizationRepository } from "../../src/monetization/MonetizationRepository";
import { MonetizationService } from "../../src/monetization/MonetizationService";
import { NotificationRepository } from "../../src/notification/NotificationRepository";
import { NotificationService } from "../../src/NotificationService";
import { ErrorCode } from "../../src/util/appError";
import { DrawingCache, QuotaCache, TokenCache } from "../../src/util/redisClient";
import {
  closeConnections,
  getQuota,
  getUser,
  pool,
  redisClient,
  resetState,
  selectIds,
} from "./db";

const mockPush = jest.fn();
jest.mock("firebase-admin/messaging", () => ({
  getMessaging: () => ({ send: mockPush }),
}));

// Signing upload URLs works offline; only the calls to the storage are faked
const s3 = new S3Client({
  region: "us-east-1",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const storage = jest.fn();
s3.send = storage;

const notifications = new NotificationService(new NotificationRepository(pool));
const drawingCache = new DrawingCache(redisClient);
const auth = new AuthService(
  new AuthRepository(pool),
  new TokenCache(redisClient),
  notifications,
  drawingCache,
);
const monetization = new MonetizationService(
  new MonetizationRepository(pool),
  new QuotaCache(redisClient),
  notifications,
);
const drawings = new DrawingService(
  new DrawingRepository(pool, s3),
  notifications,
  drawingCache,
  monetization,
);
const cleanup = new CleanupService(pool, s3);

interface Person {
  id: string;
  jwt: string;
  device: string;
}

// Two people on two phones, paired the way the app does it
async function createPair(first: string, second: string): Promise<[Person, Person]> {
  const owner = await auth.createAnonymousUser(`key-${first}`, `id-${first}`);
  await notifications.saveFCMToken(owner.userId, `phone-${first}`);
  const guest = await auth.joinPairWithCode(
    owner.pairCode,
    `key-${second}`,
    `id-${second}`,
  );
  await notifications.saveFCMToken(guest.userId, `phone-${second}`);
  return [
    { id: owner.userId, jwt: owner.token, device: `phone-${first}` },
    { id: guest.userId, jwt: guest.token, device: `phone-${second}` },
  ];
}

async function sendDrawing(from: Person, iv: string): Promise<string> {
  const { filekey } = await drawings.addNewDrawing(from.id);
  await drawings.confirmUploadDrawingAndNotify(from.id, filekey, iv);
  return filekey;
}

const pushes = () =>
  mockPush.mock.calls.map(([m]) => `${m.data.type} -> ${m.token}`).sort();

async function checkJwt(person: Person): Promise<string> {
  const next = jest.fn();
  await readyMiddleware(auth)(
    { headers: { authorization: `Bearer ${person.jwt}` } } as never,
    {} as never,
    next,
  );
  return next.mock.calls[0][0]?.code ?? "OK";
}

describe("two pairs using the app", () => {
  let anna: Person;
  let bartek: Person;
  let celina: Person;
  let darek: Person;

  beforeEach(async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "error").mockImplementation(() => {});
    await resetState();
    storage.mockReset().mockResolvedValue({ ContentLength: 1000 });
    mockPush.mockReset().mockResolvedValue("message-id");
    [anna, bartek] = await createPair("anna", "bartek");
    [celina, darek] = await createPair("celina", "darek");
    mockPush.mockClear();
  });

  afterAll(closeConnections);

  test("When everyone sends a drawing then each one gets only the partner's drawing", async () => {
    // Arrange
    // (two pairs from beforeEach)

    // Act
    const [fromAnna, fromCelina] = await Promise.all([
      sendDrawing(anna, "iv-anna"),
      sendDrawing(celina, "iv-celina"),
    ]);
    const [fromBartek, fromDarek] = await Promise.all([
      sendDrawing(bartek, "iv-bartek"),
      sendDrawing(darek, "iv-darek"),
    ]);

    // Assert
    const received = async (p: Person) => drawings.getNewDrawing(p.id);
    expect((await received(anna))!.imageUrl).toContain(fromBartek);
    expect((await received(bartek))!.imageUrl).toContain(fromAnna);
    expect((await received(celina))!.imageUrl).toContain(fromDarek);
    expect((await received(darek))!.imageUrl).toContain(fromCelina);
    expect(pushes()).toStrictEqual(
      [anna, bartek, celina, darek].map((p) => `NEW_DRAWING -> ${p.device}`),
    );
  });

  test("When a newer drawing arrives then the cached one is replaced", async () => {
    // Arrange
    await sendDrawing(anna, "first");
    await drawings.getNewDrawing(bartek.id);

    // Act
    await sendDrawing(anna, "second");

    // Assert
    expect((await drawings.getNewDrawing(bartek.id))!.iv).toStrictEqual("second");
  });

  test("When a file of another pair is confirmed then it is rejected", async () => {
    // Arrange
    const { filekey } = await drawings.addNewDrawing(anna.id);

    // Act
    const error = await drawings
      .confirmUploadDrawingAndNotify(celina.id, filekey, "iv")
      .catch((e) => e);

    // Assert
    expect(error.code).toStrictEqual(ErrorCode.INVALID_FILE_KEY);
    expect(await selectIds("drawings")).toHaveLength(0);
  });

  test("When one upload is confirmed twice at once then it counts once", async () => {
    // Arrange
    const { filekey } = await drawings.addNewDrawing(anna.id);

    // Act
    await Promise.all([
      drawings.confirmUploadDrawingAndNotify(anna.id, filekey, "iv"),
      drawings.confirmUploadDrawingAndNotify(anna.id, filekey, "iv"),
    ]);

    // Assert
    expect(await selectIds("drawings")).toHaveLength(1);
    expect((await getQuota(anna.id)).daily_sends_count).toStrictEqual(1);
    expect(pushes()).toStrictEqual([`NEW_DRAWING -> ${bartek.device}`]);
  });

  test("When the limit is used up before the confirmation then nothing is saved or pushed", async () => {
    // Arrange
    const { filekey } = await drawings.addNewDrawing(anna.id);
    await sendDrawing(anna, "1");
    await sendDrawing(anna, "2");
    mockPush.mockClear();

    // Act
    const error = await drawings
      .confirmUploadDrawingAndNotify(anna.id, filekey, "3")
      .catch((e) => e);

    // Assert
    expect(error.code).toStrictEqual(ErrorCode.QUOTA_EXCEEDED);
    expect(await selectIds("drawings")).toHaveLength(2);
    expect(pushes()).toStrictEqual([]);
  });

  test("When the upload is missing in storage then no quota is used", async () => {
    // Arrange
    const { filekey } = await drawings.addNewDrawing(anna.id);
    storage.mockRejectedValue(Object.assign(new Error(), { name: "NotFound" }));

    // Act
    const error = await drawings
      .confirmUploadDrawingAndNotify(anna.id, filekey, "iv")
      .catch((e) => e);

    // Assert
    expect(error.code).toStrictEqual(ErrorCode.FILE_NOT_FOUND);
    expect((await getQuota(anna.id)).daily_sends_count).toStrictEqual(0);
  });

  // KNOWN LIMITATION: the file name is only the pair id and the millisecond.
  // This test describes the current behaviour; change it together with the fix.
  test("When partners ask for an upload in the same millisecond then one drawing is lost", async () => {
    // Arrange
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now());
    const forAnna = await drawings.addNewDrawing(anna.id);
    const forBartek = await drawings.addNewDrawing(bartek.id);
    clock.mockRestore();

    // Act
    await drawings.confirmUploadDrawingAndNotify(anna.id, forAnna.filekey, "iv-anna");
    await drawings.confirmUploadDrawingAndNotify(bartek.id, forBartek.filekey, "iv-bartek");

    // Assert
    expect(forBartek.filekey).toStrictEqual(forAnna.filekey);
    expect(await selectIds("drawings")).toHaveLength(1);
    // Bartek's confirmation looks like a repeat: Anna gets no drawing and no push
    expect(await drawings.getNewDrawing(anna.id)).toBeNull();
    expect(pushes()).toStrictEqual([`NEW_DRAWING -> ${bartek.device}`]);
  });

  test("When one person leaves then only that pair stops working", async () => {
    // Arrange
    await sendDrawing(anna, "iv");
    await drawings.getNewDrawing(bartek.id);
    mockPush.mockClear();

    // Act
    await auth.leavePair(anna.id);

    // Assert
    expect(pushes()).toStrictEqual([`PAIR_DISCONNECTED -> ${bartek.device}`]);
    expect(await checkJwt(anna)).toStrictEqual(ErrorCode.TOKEN_REVOKED);
    expect(await checkJwt(bartek)).toStrictEqual("OK");
    expect(await drawings.getNewDrawing(bartek.id)).toBeNull();
    await expect(drawings.addNewDrawing(bartek.id)).rejects.toMatchObject({
      code: ErrorCode.NOT_IN_PAIR,
    });
    await expect(sendDrawing(celina, "iv")).resolves.toBeDefined();
  });

  test("When people leave and pair again then the used limit stays", async () => {
    // Arrange
    await sendDrawing(anna, "1");
    await sendDrawing(anna, "2");
    await auth.leavePair(anna.id);

    // Act
    const [annaAgain, bartekAgain] = await createPair("anna", "bartek");

    // Assert
    expect(annaAgain.id).not.toStrictEqual(anna.id);
    await expect(sendDrawing(annaAgain, "3")).rejects.toMatchObject({
      code: ErrorCode.QUOTA_EXCEEDED,
    });
    await expect(sendDrawing(bartekAgain, "1")).resolves.toBeDefined();
  });

  test("When the account no longer exists then its token is revoked", async () => {
    // Arrange
    await pool.query("DELETE FROM users WHERE id = $1", [anna.id]);
    await redisClient.flushdb();

    // Act
    const code = await checkJwt(anna);

    // Assert
    expect(code).toStrictEqual(ErrorCode.TOKEN_REVOKED);
  });

  test("When a phone starts a new account then pushes for the old one stop reaching it", async () => {
    // Arrange
    const fresh = await auth.createAnonymousUser("key-new", "id-anna");

    // Act
    await notifications.saveFCMToken(fresh.userId, anna.device);
    await sendDrawing(bartek, "iv");

    // Assert
    expect(pushes()).toStrictEqual([]);
  });

  test("When Firebase rejects a token then it is removed", async () => {
    // Arrange
    mockPush.mockRejectedValue({
      code: "messaging/registration-token-not-registered",
    });

    // Act
    await sendDrawing(anna, "iv");

    // Assert
    expect((await getUser(bartek.id)).fcm_token).toBeNull();
    expect((await getUser(darek.id)).fcm_token).toStrictEqual(darek.device);
  });

  test("When one pair buys PRO and gets a refund then the other pair is not affected", async () => {
    // Arrange
    await monetization.verifyAndActivatePro(anna.id, "token-1", "loveletter_pro_lifetime");
    for (const iv of ["1", "2", "3"]) await sendDrawing(bartek, iv);
    await sendDrawing(celina, "1");
    await sendDrawing(celina, "2");
    await expect(sendDrawing(celina, "3")).rejects.toMatchObject({
      code: ErrorCode.QUOTA_EXCEEDED,
    });
    mockPush.mockClear();

    // Act
    const data = Buffer.from(
      JSON.stringify({ voidedPurchaseNotification: { purchaseToken: "token-1" } }),
    ).toString("base64");
    await monetization.handlePlayNotification({ message: { data } });

    // Assert
    expect(pushes()).toStrictEqual(
      [`PRO_REVOKED -> ${anna.device}`, `PRO_REVOKED -> ${bartek.device}`],
    );
    expect((await monetization.getUserQuota(bartek.id)).isPro).toStrictEqual(false);
  });

  test("When a pair breaks up and its drawings expire then cleanup removes only that pair", async () => {
    // Arrange
    await sendDrawing(anna, "iv");
    await sendDrawing(celina, "iv");
    await auth.leavePair(anna.id);
    await pool.query("UPDATE users SET created_at = NOW() - INTERVAL '2 days'");
    await pool.query("UPDATE pairs SET created_at = NOW() - INTERVAL '2 days'");
    await pool.query("UPDATE drawings SET expires_at = NOW() WHERE sender_id = $1", [anna.id]);

    // Act
    await cleanup.runCleanup();

    // Assert
    expect((await selectIds("users")).sort()).toStrictEqual(
      [celina.id, darek.id].sort(),
    );
    expect(await selectIds("pairs")).toHaveLength(1);
    expect(await selectIds("drawings")).toHaveLength(1);
  });
});
