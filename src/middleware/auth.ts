import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { JwtPayload } from "../types/Auth";
import { AuthService } from "../auth/AuthService";
import { AppError, ErrorCode } from "../util/appError";

export const readyMiddleware = (authService: AuthService) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.split(" ")[1];

      if (!token) {
        return next(
          new AppError(
            ErrorCode.UNAUTHORIZED,
            "Unauthorized: Malformed Bearer Token",
            401,
          ),
        );
      }

      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return next(
          new AppError(
            ErrorCode.INTERNAL_ERROR,
            "Internal server error: JWT secret not configured",
            500,
          ),
        );
      }

      let decoded: JwtPayload;
      try {
        decoded = jwt.verify(token, secret) as unknown as JwtPayload;
      } catch {
        return next(
          new AppError(
            ErrorCode.UNAUTHORIZED,
            "Invalid or expired JWT token",
            401,
          ),
        );
      }

      try {
        const currentTokenVersion = await authService.getTokenVersion(
          decoded.userId,
        );

        if (currentTokenVersion !== Number(decoded.tokenVersion)) {
          return next(
            new AppError(
              ErrorCode.TOKEN_REVOKED,
              "Token has been revoked or user doesn't exist",
              401,
            ),
          );
        }

        req.userId = decoded.userId;
        return next();
      } catch (err) {
        // A database or Redis failure must not look like a bad token: the app
        // deletes its keys on 401. The error handler logs it and answers 500.
        return next(err);
      }
    } else {
      return next(
        new AppError(
          ErrorCode.UNAUTHORIZED,
          "Unauthorized: Missing Bearer Token",
          401,
        ),
      );
    }
  };
};
