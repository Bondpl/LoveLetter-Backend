import { pool } from "./util/dataBaseConnector";
import { s3Client } from "./util/s3Client";
import {
  redisClient,
  DrawingCache,
  TokenCache,
  QuotaCache,
} from "./util/redisClient";
import { NotificationService } from "./NotificationService";
import { NotificationRepository } from "./notification/NotificationRepository";
import { DrawingRepository } from "./drawing/DrawingRepository";
import { DrawingService } from "./drawing/DrawingService";
import { AuthRepository } from "./auth/AuthRepository";
import { AuthService } from "./auth/AuthService";
import { MonetizationRepository } from "./monetization/MonetizationRepository";
import { MonetizationService } from "./monetization/MonetizationService";

// Caches
const drawingCache = new DrawingCache(redisClient);
const tokenCache = new TokenCache(redisClient);
const quotaCache = new QuotaCache(redisClient);

// Repositories
const drawingRepository = new DrawingRepository(pool, s3Client);
const authRepository = new AuthRepository(pool);
const monetizationRepository = new MonetizationRepository(pool);
const notificationRepository = new NotificationRepository(pool);

// Services
const notificationService = new NotificationService(notificationRepository);

export const monetizationService = new MonetizationService(
  monetizationRepository,
  quotaCache,
  notificationService,
);

export const drawingService = new DrawingService(
  drawingRepository,
  notificationService,
  drawingCache,
  monetizationService,
);

export const authService = new AuthService(
  authRepository,
  tokenCache,
  notificationService,
  drawingCache,
);
