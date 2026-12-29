import type { Request, Response } from "express";
import { config } from "../../src/config";
import {
  requireInternalSecret,
  requirePlayNotificationSecret,
} from "../../src/middleware/internalAuth";
import { ErrorCode } from "../../src/util/appError";

const SECRET = "scheduler-shared-secret";

const buildRequest = (secretHeader?: unknown): Request =>
  ({ headers: { "x-internal-secret": secretHeader } }) as unknown as Request;

describe("requireInternalSecret", () => {
  const originalSecret = config.internal.secret;
  let next: jest.Mock;

  const run = (secretHeader?: unknown) =>
    requireInternalSecret(buildRequest(secretHeader), {} as Response, next);

  beforeEach(() => {
    jest.resetAllMocks();
    config.internal.secret = SECRET;
    next = jest.fn();
  });

  afterAll(() => {
    config.internal.secret = originalSecret;
  });

  test("When the header matches the secret then the request is passed on", () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    run(SECRET);

    // Assert
    expect(next).toHaveBeenCalledWith();
  });

  test.each([
    ["is missing", undefined],
    ["is wrong", "other-secret"],
    ["is empty", ""],
    ["is longer than the secret", `${SECRET}-extra`],
    ["is sent more than once", [SECRET, SECRET]],
  ])(
    "When the header %s then FORBIDDEN error with status 403 is passed on",
    (_label, header) => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      run(header);

      // Assert
      const error = next.mock.calls[0]![0];
      expect(error.code).toStrictEqual(ErrorCode.FORBIDDEN);
      expect(error.status).toStrictEqual(403);
    },
  );

  test("When no secret is configured then the endpoint is disabled with status 503", () => {
    // Arrange
    config.internal.secret = "";

    // Act
    run(SECRET);

    // Assert
    const error = next.mock.calls[0]![0];
    expect(error.status).toStrictEqual(503);
  });

  test("When no secret is configured then an empty header does not open the endpoint", () => {
    // Arrange
    config.internal.secret = "";

    // Act
    run("");

    // Assert
    expect(next).not.toHaveBeenCalledWith();
  });
});

describe("requirePlayNotificationSecret", () => {
  const PLAY_SECRET = "pubsub-push-secret";
  const originalSecret = config.internal.playNotificationsSecret;
  const originalSchedulerSecret = config.internal.secret;
  let next: jest.Mock;

  const buildQueryRequest = (token?: unknown): Request =>
    ({ query: { token } }) as unknown as Request;
  const run = (token?: unknown) =>
    requirePlayNotificationSecret(buildQueryRequest(token), {} as Response, next);

  beforeEach(() => {
    jest.resetAllMocks();
    config.internal.playNotificationsSecret = PLAY_SECRET;
    next = jest.fn();
  });

  afterAll(() => {
    config.internal.playNotificationsSecret = originalSecret;
    config.internal.secret = originalSchedulerSecret;
  });

  test("When the token in the URL matches the secret then the request is passed on", () => {
    // Arrange
    // (default mocks from beforeEach)

    // Act
    run(PLAY_SECRET);

    // Assert
    expect(next).toHaveBeenCalledWith();
  });

  test.each([
    ["is missing", undefined],
    ["is wrong", "other-secret"],
    ["is empty", ""],
    ["is sent more than once", [PLAY_SECRET, PLAY_SECRET]],
  ])(
    "When the token %s then FORBIDDEN error with status 403 is passed on",
    (_label, token) => {
      // Arrange
      // (default mocks from beforeEach)

      // Act
      run(token);

      // Assert
      const error = next.mock.calls[0]![0];
      expect(error.code).toStrictEqual(ErrorCode.FORBIDDEN);
      expect(error.status).toStrictEqual(403);
    },
  );

  test("When no secret is configured then the endpoint is disabled with status 503", () => {
    // Arrange
    config.internal.playNotificationsSecret = "";

    // Act
    run(PLAY_SECRET);

    // Assert
    const error = next.mock.calls[0]![0];
    expect(error.status).toStrictEqual(503);
  });

  test("When only the scheduler secret is configured then the Play endpoint stays disabled", () => {
    // Arrange
    config.internal.playNotificationsSecret = "";
    config.internal.secret = PLAY_SECRET;

    // Act
    run(PLAY_SECRET);

    // Assert
    const error = next.mock.calls[0]![0];
    expect(error.status).toStrictEqual(503);
  });
});
