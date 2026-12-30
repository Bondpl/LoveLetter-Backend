import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { AuthService } from "../../src/auth/AuthService";
import { readyMiddleware } from "../../src/middleware/auth";
import { AppError, ErrorCode } from "../../src/util/appError";

const JWT_SECRET = "test-secret";
const OTHER_SECRET = "another-secret";
const USER_ID = "user-0001";
const TOKEN_VERSION = 3;
const EXPIRED_AT_SECONDS = new Date("2020-01-01T00:00:00Z").getTime() / 1000;

const createRequest = (authorization?: string): Request =>
  ({ headers: { authorization } }) as unknown as Request;

const signToken = (
  payload: Record<string, unknown>,
  secret: string = JWT_SECRET,
): string => jwt.sign(payload, secret);

describe("readyMiddleware", () => {
  let middleware: ReturnType<typeof readyMiddleware>;
  let mockAuthService: { getTokenVersion: jest.Mock };
  let mockNext: jest.Mock;
  let response: Response;
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(() => {
    jest.resetAllMocks();
    process.env.JWT_SECRET = JWT_SECRET;

    mockAuthService = { getTokenVersion: jest.fn() };
    mockAuthService.getTokenVersion.mockResolvedValue(TOKEN_VERSION);
    mockNext = jest.fn();
    response = {} as Response;

    middleware = readyMiddleware(mockAuthService as unknown as AuthService);
  });

  afterAll(() => {
    process.env.JWT_SECRET = originalJwtSecret;
  });

  test.each([[undefined], ["Basic abc123"], ["Bearer"], ["token-without-scheme"]])(
    "When the authorization header is %p then UNAUTHORIZED error with status 401 is passed on",
    async (header) => {
      // Arrange
      const request = createRequest(header);

      // Act
      await middleware(request, response, mockNext as NextFunction);

      // Assert
      expect(mockNext).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ErrorCode.UNAUTHORIZED,
          status: 401,
          message: "Unauthorized: Missing Bearer Token",
        }),
      );
    },
  );

  test("When the bearer token is empty then UNAUTHORIZED error about a malformed token is passed on", async () => {
    // Arrange
    const request = createRequest("Bearer ");

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith(
      expect.objectContaining({
        code: ErrorCode.UNAUTHORIZED,
        status: 401,
        message: "Unauthorized: Malformed Bearer Token",
      }),
    );
  });

  test("When JWT secret is not configured then INTERNAL_ERROR with status 500 is passed on", async () => {
    // Arrange
    delete process.env.JWT_SECRET;
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.INTERNAL_ERROR, status: 500 }),
    );
  });

  test("When the token is valid and current then the request is passed on without an error", async () => {
    // Arrange
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith();
  });

  test("When the token is valid and current then the user id is set on the request", async () => {
    // Arrange
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(request.userId).toStrictEqual(USER_ID);
  });

  test("When the token version is a numeric string then it is compared as a number", async () => {
    // Arrange
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: String(TOKEN_VERSION) })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith();
  });

  test("When the token version is outdated then TOKEN_REVOKED error with status 401 is passed on", async () => {
    // Arrange
    mockAuthService.getTokenVersion.mockResolvedValue(TOKEN_VERSION + 1);
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.TOKEN_REVOKED, status: 401 }),
    );
  });

  test("When the token version is outdated then the user id is not set on the request", async () => {
    // Arrange
    mockAuthService.getTokenVersion.mockResolvedValue(TOKEN_VERSION + 1);
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(request.userId).toBeUndefined();
  });

  test.each([
    [
      "signed with another secret",
      signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION }, OTHER_SECRET),
    ],
    [
      "expired",
      signToken({
        userId: USER_ID,
        tokenVersion: TOKEN_VERSION,
        exp: EXPIRED_AT_SECONDS,
      }),
    ],
    ["not a JWT at all", "not-a-jwt"],
  ])(
    "When the token is %s then UNAUTHORIZED error about an invalid token is passed on",
    async (_label, token) => {
      // Arrange
      const request = createRequest(`Bearer ${token}`);

      // Act
      await middleware(request, response, mockNext as NextFunction);

      // Assert
      expect(mockNext).toHaveBeenCalledWith(
        expect.objectContaining({
          code: ErrorCode.UNAUTHORIZED,
          status: 401,
          message: "Invalid or expired JWT token",
        }),
      );
    },
  );

  test("When the token version lookup fails with an app error then that error is passed on", async () => {
    // Arrange
    const lookupError = new AppError(
      ErrorCode.INTERNAL_ERROR,
      "token store unavailable",
      503,
    );
    mockAuthService.getTokenVersion.mockRejectedValue(lookupError);
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith(lookupError);
  });

  test("When the token version lookup fails with an unexpected error then it is passed on and not turned into 401", async () => {
    // Arrange
    const lookupError = new Error("database timeout");
    mockAuthService.getTokenVersion.mockRejectedValue(lookupError);
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(mockNext).toHaveBeenCalledWith(lookupError);
  });

  test("When the token version lookup fails with an unexpected error then the user id is not set on the request", async () => {
    // Arrange
    mockAuthService.getTokenVersion.mockRejectedValue(new Error("redis down"));
    const request = createRequest(
      `Bearer ${signToken({ userId: USER_ID, tokenVersion: TOKEN_VERSION })}`,
    );

    // Act
    await middleware(request, response, mockNext as NextFunction);

    // Assert
    expect(request.userId).toBeUndefined();
  });
});
