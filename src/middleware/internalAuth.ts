import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { config } from "../config";
import { AppError, ErrorCode } from "../util/appError";

const sha256 = (value: string): Buffer =>
  crypto.createHash("sha256").update(value).digest();

/**
 * Guards endpoints meant for Cloud Scheduler only. The caller sends the shared
 * secret in the `x-internal-secret` header. With no secret configured the
 * endpoints stay switched off instead of being open.
 */
export const requireInternalSecret = (
  req: Request,
  _res: Response,
  next: NextFunction,
) => {
  const expected = config.internal.secret;
  if (!expected) {
    return next(
      new AppError(
        ErrorCode.INTERNAL_ERROR,
        "Internal endpoints are not configured",
        503,
      ),
    );
  }

  const provided = req.headers["x-internal-secret"];
  if (typeof provided !== "string") {
    return next(
      new AppError(ErrorCode.FORBIDDEN, "Forbidden", 403),
    );
  }

  // Hashing first gives both sides the same length, as timingSafeEqual needs.
  if (!crypto.timingSafeEqual(sha256(provided), sha256(expected))) {
    return next(
      new AppError(ErrorCode.FORBIDDEN, "Forbidden", 403),
    );
  }

  return next();
};
