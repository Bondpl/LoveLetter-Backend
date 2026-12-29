import rateLimit from "express-rate-limit";
import { Drawing } from "../types/Drawing";
import RedisStore from "rate-limit-redis";
import Redis from "ioredis";
import { ErrorCode } from "./appError";
import { config } from "../config";

export const redisClient = new Redis(
  process.env.REDIS_URL || "redis://localhost:6379",
);
redisClient.on("connect", () => console.log("Redis connected"));
redisClient.on("error", (err) => console.log("Redis Client Error", err));

// Adds the environment prefix (REDIS_KEY_PREFIX) to every key this app writes.
export function redisKey(key: string): string {
  const prefix = config.redis.keyPrefix;
  return prefix ? `${prefix}:${key}` : key;
}

// Every limiter needs its own prefix: with the shared default prefix, limiters
// keyed by the same userId would count against one another.
function createRedisStore(prefix: string) {
  return new RedisStore({
    prefix: redisKey(`rl:${prefix}:`),
    sendCommand: (...args: string[]) =>
      redisClient.call(args[0]!, ...args.slice(1)) as any,
  });
}

export const drawingLimiter = rateLimit({
  windowMs: config.rateLimits.drawingWindowMs,
  max: config.rateLimits.drawingMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Rate limit exceeded. Try again in a minute.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => {
    return req.userId;
  },
  store: createRedisStore("drawing"),
});

export const adRewardLimiter = rateLimit({
  windowMs: config.rateLimits.adRewardWindowMs,
  max: config.rateLimits.adRewardMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many ad reward requests. Please try again later.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => {
    return req.userId;
  },
  store: createRedisStore("ad-reward"),
});

// Per-IP safety net in front of every route, including unauthenticated ones.
export const globalLimiter = rateLimit({
  windowMs: config.rateLimits.globalWindowMs,
  max: config.rateLimits.globalMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many requests. Please try again later.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: any) => req.path === "/health",
  store: createRedisStore("global"),
});

// Per-user limit for every authenticated route (runs after the JWT check).
export const userLimiter = rateLimit({
  windowMs: config.rateLimits.userWindowMs,
  max: config.rateLimits.userMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many requests. Please slow down.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => {
    return req.userId;
  },
  store: createRedisStore("user"),
});

export const purchaseLimiter = rateLimit({
  windowMs: config.rateLimits.purchaseWindowMs,
  max: config.rateLimits.purchaseMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many purchase verification requests. Please try again later.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => {
    return req.userId;
  },
  store: createRedisStore("purchase"),
});

export const ssvLimiter = rateLimit({
  windowMs: config.rateLimits.ssvWindowMs,
  max: config.rateLimits.ssvMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many requests.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  store: createRedisStore("ssv"),
});

export class DrawingCache {
  constructor(private redis: Redis) {}

  private getPartnerDrawingKey(userId: string): string {
    return redisKey(`latest_drawing:${userId}`);
  }

  async getLatestDrawing(userId: string): Promise<Drawing | null> {
    const key = this.getPartnerDrawingKey(userId);
    const raw = await this.redis.get(key);
    if (!raw) return null;
    return JSON.parse(raw) as Drawing;
  }

  async saveLatestDrawing(userId: string, drawing: Drawing): Promise<void> {
    const key = this.getPartnerDrawingKey(userId);
    await this.redis.set(key, JSON.stringify(drawing), "EX", 3600);
  }
  async clearDrawing(userId: string) {
    const key = this.getPartnerDrawingKey(userId);
    await this.redis.del(key);
  }
}

export class TokenCache {
  constructor(private redis: Redis) {}
  private getTokenVersionKey(userId: string): string {
    return redisKey(`jwtVersion:${userId}`);
  }

  async getTokenVersion(userId: string) {
    const key = this.getTokenVersionKey(userId);
    const version = await this.redis.get(key);
    if (version !== null) {
      return parseInt(version, 10);
    }
    return null;
  }

  async setTokenVersion(userId: string, version: number) {
    const key = this.getTokenVersionKey(userId);
    await this.redis.set(key, JSON.stringify(version), "EX", 3600);
  }

  async clearTokenVersion(userId: string): Promise<void> {
    const key = this.getTokenVersionKey(userId);
    await this.redis.del(key);
  }
}

export const authLimiter = rateLimit({
  windowMs: config.rateLimits.authWindowMs,
  max: config.rateLimits.authMax,
  message: {
    code: ErrorCode.RATE_LIMIT_EXCEEDED,
    error: "Too many requests. Please try again in a minute.",
    status: 429,
  },
  standardHeaders: true,
  legacyHeaders: false,
  store: createRedisStore("auth"),
});

export class QuotaCache {
  private static readonly SSV_TX_TTL_SEC = 24 * 60 * 60; // 24 hours

  constructor(private redis: Redis) {}

  getNextUtcMidnightIso(now = new Date()): string {
    const next = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + 1,
        0,
        0,
        0,
        0,
      ),
    );
    return next.toISOString();
  }

  async claimAdCooldown(userId: string, cooldownSec: number): Promise<boolean> {
    if (cooldownSec <= 0) return true;
    const res = await this.redis.set(
      redisKey(`quota:ad_cooldown:${userId}`),
      "1",
      "EX",
      cooldownSec,
      "NX",
    );
    return res === "OK";
  }

  async releaseAdCooldown(userId: string): Promise<void> {
    await this.redis.del(redisKey(`quota:ad_cooldown:${userId}`));
  }

  async releaseSsvTransaction(transactionId: string): Promise<void> {
    await this.redis.del(redisKey(`quota:ssv_tx:${transactionId}`));
  }

  async claimSsvTransaction(transactionId: string): Promise<boolean> {
    const res = await this.redis.set(
      redisKey(`quota:ssv_tx:${transactionId}`),
      "1",
      "EX",
      QuotaCache.SSV_TX_TTL_SEC,
      "NX",
    );
    return res === "OK";
  }
}
