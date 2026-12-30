import "dotenv/config";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import helmet from "helmet";
import { initializeApp, cert } from "firebase-admin/app";
import { pool } from "./util/dataBaseConnector";
import { s3Client } from "./util/s3Client";
import {
  drawingLimiter,
  adRewardLimiter,
  redisClient,
  authLimiter,
  globalLimiter,
  userLimiter,
  purchaseLimiter,
  ssvLimiter,
} from "./util/redisClient";
import { readyMiddleware } from "./middleware/auth";
import {
  requireInternalSecret,
  requirePlayNotificationSecret,
} from "./middleware/internalAuth";
import { FcmTokenBody } from "./types/FcmTokenRequest";
import "./types/Auth";
import { CleanupService } from "./cleanup/CleanupService";
import { authService, drawingService, monetizationService } from "./container";
import { AppError, ErrorCode } from "./util/appError";
import { config } from "./config";

if (!process.env.JWT_SECRET) {
  console.error("FATAL: JWT_SECRET environment variable is not configured.");
  process.exit(1);
}

if (process.env.FIREBASE_CREDENTIALS) {
  try {
    const serviceAccount = JSON.parse(process.env.FIREBASE_CREDENTIALS);
    initializeApp({
      credential: cert(serviceAccount),
    });
    console.log("Firebase initialized successfully.");
  } catch (error) {
    console.error("Failed to parse or initialize FIREBASE_CREDENTIALS:", error);
  }
} else {
  console.warn(
    "FIREBASE_CREDENTIALS is not set. Running without Firebase notifications.",
  );
}

const app = express();
app.set("trust proxy", 1);
app.use(helmet());
app.use(globalLimiter);
app.use(express.json());

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    await redisClient.ping();
    res
      .status(200)
      .json({ status: "healthy", timestamp: new Date().toISOString() });
  } catch (err: any) {
    res.status(503).json({ status: "unhealthy", error: err.message });
  }
});

const port = process.env.PORT ? parseInt(process.env.PORT) : 8080;
// JWT check first, then the per-user limit (needs req.userId).
const requireAuth = express.Router();
requireAuth.use(readyMiddleware(authService), userLimiter);

const cleanupService = new CleanupService(pool, s3Client);

function requireDeviceId(deviceId: unknown): string {
  if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 128) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "deviceId is required", 400);
  }
  return deviceId.trim();
}

app.post("/api/auth/anonymous", authLimiter, async (req, res) => {
  const { publicKey, deviceId } = req.body ?? {};
  if (!publicKey) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "publicKey is required",
      400,
    );
  }
  const result = await authService.createAnonymousUser(
    publicKey,
    requireDeviceId(deviceId),
  );
  res.status(200).json(result);
});

app.post("/api/pairs/join", authLimiter, async (req, res) => {
  const { pairCode, publicKey, deviceId } = req.body ?? {};
  if (!publicKey) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "publicKey is required",
      400,
    );
  }
  if (!pairCode) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "pairCode is required", 400);
  }

  const result = await authService.joinPairWithCode(
    pairCode,
    publicKey,
    requireDeviceId(deviceId),
  );
  res.status(200).json(result);
});

app.get("/api/pairs/status", requireAuth, async (req, res) => {
  const userId = req.userId!;
  const result = await authService.getPairStatus(userId);
  res.status(200).json(result);
});

app.post("/api/pairs/leave", requireAuth, async (req, res) => {
  const userId = req.userId!;
  await authService.leavePair(userId);
  res.status(200).json({ message: "Left pair successfully" });
});

app.post("/api/drawings", requireAuth, drawingLimiter, async (req, res) => {
  const senderId = req.userId!;
  const urlData = await drawingService.addNewDrawing(senderId);
  res.status(200).json(urlData);
});

app.post("/api/drawings/confirm", requireAuth, async (req, res) => {
  const senderId = req.userId!;
  const { filekey, iv } = req.body ?? {};

  if (!filekey) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "filekey is required", 400);
  }
  if (!iv) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "iv is required", 400);
  }

  const quota = await drawingService.confirmUploadDrawingAndNotify(
    senderId,
    filekey,
    iv,
  );
  res.status(200).json({ message: "Upload confirmed.", quota });
});

app.get("/api/drawings", requireAuth, async (req, res) => {
  const myUserId = req.userId!;
  const drawingUrl = await drawingService.getNewDrawing(myUserId);

  if (drawingUrl) {
    return res.status(200).json({ drawingUrl });
  }
  throw new AppError(ErrorCode.DRAWING_NOT_FOUND, "No new drawings found", 404);
});

app.post("/api/fcm-token", requireAuth, async (req, res) => {
  const userId = req.userId!;
  const { fcmToken } = (req.body ?? {}) as FcmTokenBody;

  await drawingService.saveFcmToken({ userId, token: fcmToken });
  res.status(200).json({ message: "FCM token saved successfully" });
});

app.get("/api/quota", requireAuth, async (req, res) => {
  const userId = req.userId!;
  const quota = await monetizationService.getUserQuota(userId);
  res.status(200).json(quota);
});

app.post("/api/ads/reward", requireAuth, adRewardLimiter, async (req, res) => {
  const userId = req.userId!;
  const quota = await monetizationService.claimClientAdReward(userId);
  res.status(200).json({ message: "Ad reward granted.", quota });
});

app.get("/api/ads/ssv", ssvLimiter, async (req, res) => {
  await monetizationService.handleAdMobSsvCallback(req.originalUrl);
  res.status(200).json({ message: "SSV reward processed." });
});

app.post(
  "/api/purchases/verify",
  requireAuth,
  purchaseLimiter,
  async (req, res) => {
    const userId = req.userId!;
    const { purchaseToken, productId } = req.body ?? {};

    if (!purchaseToken || typeof purchaseToken !== "string") {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "purchaseToken is required",
        400,
      );
    }
    if (!productId || typeof productId !== "string") {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "productId is required",
        400,
      );
    }

    const result = await monetizationService.verifyAndActivatePro(
      userId,
      purchaseToken,
      productId,
    );
    res.status(200).json(result);
  },
);

// Called by Cloud Scheduler (wakes Cloud Run from zero). The work must finish
// before the response: after it the instance may be put to sleep.
app.post(
  "/internal/voided-purchases/sync",
  requireInternalSecret,
  async (_req, res) => {
    const result = await monetizationService.syncVoidedPurchases();
    res.status(200).json(result);
  },
);

// Google Play real-time developer notifications, pushed by Pub/Sub. A 2xx
// acknowledges the message; an error makes Pub/Sub deliver it again.
app.post(
  "/internal/play-notifications",
  requirePlayNotificationSecret,
  async (req, res) => {
    const result = await monetizationService.handlePlayNotification(req.body);
    res.status(200).json(result);
  },
);

// Cleanup on a real schedule instead of relying on the in-process timer, which
// only fires while a Cloud Run instance happens to be alive. Awaited on purpose.
app.post("/internal/cleanup", requireInternalSecret, async (_req, res) => {
  const outcome = await cleanupService.runCleanup();
  if (outcome === "failed") {
    // 5xx makes Cloud Scheduler retry; the cleanup itself is idempotent.
    throw new AppError(ErrorCode.INTERNAL_ERROR, "Cleanup failed", 500);
  }
  res.status(200).json({ status: outcome });
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof AppError) {
    return res.status(err.status).json({
      code: err.code,
      error: err.message,
      status: err.status,
      ...(err.details ? { details: err.details } : {}),
    });
  }

  if (
    err instanceof SyntaxError &&
    "body" in err &&
    (err as any).status === 400
  ) {
    return res.status(400).json({
      code: ErrorCode.VALIDATION_ERROR,
      error: "Malformed JSON payload in request body",
      status: 400,
    });
  }

  const status =
    typeof err.status === "number" && err.status >= 400 && err.status < 600
      ? err.status
      : 500;

  if (status >= 500) {
    console.error(`[${new Date().toISOString()}] Internal Server Error:`, err);
    const message = config.isProduction
      ? "Internal server error"
      : err.message || "Internal server error";
    return res.status(status).json({
      code: ErrorCode.INTERNAL_ERROR,
      error: message,
      status,
    });
  }

  return res.status(status).json({
    code: ErrorCode.INTERNAL_ERROR,
    error: err.message || "An unexpected error occurred",
    status,
  });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${port}`);
});

let isShuttingDown = false;

const gracefulShutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\nReceived ${signal}. Gracefully shutting down...`);

  cleanupService.stopScheduler();

  const forceExitTimeout = setTimeout(() => {
    console.error("Graceful shutdown timed out. Forcing exit...");
    process.exit(1);
  }, 10000);
  forceExitTimeout.unref();

  server.close(async (err) => {
    if (err) {
      console.error("Error while closing HTTP server:", err);
    } else {
      console.log("HTTP server closed to new requests.");
    }

    try {
      await pool.end();
      console.log("PostgreSQL connection pool closed.");
    } catch (poolErr) {
      console.error("Error closing database pool:", poolErr);
    }

    try {
      await redisClient.quit();
      console.log("Redis client connection closed.");
    } catch (redisErr) {
      console.error("Error closing Redis connection:", redisErr);
    }

    console.log("Graceful shutdown completed.");
    process.exit(0);
  });
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
