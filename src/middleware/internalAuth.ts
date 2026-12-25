import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { config } from "../config";
import { AppError, ErrorCode } from "../util/appError";

const sha256 = (value: string): Buffer =>
  crypto.createHash("sha256").update(value).digest();

/**
 * Builds a guard that compares a secret sent by the caller with the configured
 * one. With no secret configured the endpoint stays switched off instead of
 * being open.
 */
const createSecretGuard =
  (
    getExpected: () => string,
    getProvided: (req: Request) => unknown,
  ) =>
  (req: Request, _res: Response, next: NextFunction) => {
    const expected = getExpected();
    if (!expected) {
      return next(
        new AppError(
          ErrorCode.INTERNAL_ERROR,
          "Internal endpoints are not configured",
          503,
        ),
      );
    }

    const provided = getProvided(req);
    if (typeof provided !== "string") {
      return next(new AppError(ErrorCode.FORBIDDEN, "Forbidden", 403));
    }

    // Hashing first gives both sides the same length, as timingSafeEqual needs.
    if (!crypto.timingSafeEqual(sha256(provided), sha256(expected))) {
      return next(new AppError(ErrorCode.FORBIDDEN, "Forbidden", 403));
    }

    return next();
  };

/**
 * Guards endpoints meant for Cloud Scheduler only. The caller sends the shared
 * secret in the `x-internal-secret` header.
 */
export const requireInternalSecret = createSecretGuard(
  () => config.internal.secret,
  (req) => req.headers["x-internal-secret"],
);

/**
 * Guards the Google Play notification endpoint. A Pub/Sub push subscription
 * cannot add headers, so the secret travels in the URL as `?token=...`.
 */
export const requirePlayNotificationSecret = createSecretGuard(
  () => config.internal.playNotificationsSecret,
  (req) => req.query.token,
);
