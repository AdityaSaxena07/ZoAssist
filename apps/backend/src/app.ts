import express, { type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "node:crypto";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import { requestLogger, errorHandler } from "./middleware/logging.js";
import { idempotencyGuard } from "./middleware/idempotency.js";
import { isProduction, isTestModeEnabled, isLocalDev } from "./lib/env-validator.js";

// Route imports
import serviceAreasRouter from "./routes/service-areas.js";
import servicesRouter from "./routes/services.js";
import availabilityRouter from "./routes/availability.js";
import fulfilmentRecoveryRouter from "./routes/fulfilment-recovery.js"; // CDE-007
import quotesRouter from "./routes/quotes.js";
import bookingsRouter from "./routes/bookings.js";
import paymentsRouter from "./routes/payments.js";
import adminRouter from "./routes/admin.js";
import authRouter from "./routes/auth.js";
import promotionsRouter from "./routes/promotions.js";
import subscriptionsRouter from "./routes/subscriptions.js";
import partnerRouter from "./routes/partner.js";
import { userRouter, waitlistRouter, supportRouter } from "./routes/user.js";
import { supportAgentRouter } from "./routes/support-agent.js";
import demandPoolsRouter from "./routes/demand-pools.js";
import { safetyRouter } from "./routes/safety.js";
import webhooksRouter from "./routes/webhooks.js";
import downloadRouter, { workerWebLoginUrl } from "./routes/download.js";
import { getPublicSettings } from "./services/platform-settings.js";
import { connectMongo } from "./lib/mongodb.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp() {
  const app = express();

  // ─── Security headers ──────────────────────────────────────────────────────
  // Scripts and styles: same-origin files only. No 'unsafe-inline', no eval, and inline
  // event-handler attributes stay blocked (script-src-attr 'none'). The admin console (src/admin)
  // is built for this policy: external admin.js (event delegation) and admin.css.
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "https://checkout.razorpay.com"],
          scriptSrcAttr: ["'none'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          // Styles: the admin console uses an external stylesheet and no inline style attributes;
          // runtime geometry is applied through the CSSOM, which CSP does not restrict.
          styleSrc: ["'self'", "https://fonts.googleapis.com"],
          fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
          imgSrc: [
            "'self'",
            "data:",
            "https://*.tile.openstreetmap.org",
            "https://*.cartocdn.com",
            "https://images.unsplash.com",
            "https://*.google.com",
          ],
          connectSrc: [
            "'self'",
            "https://api.razorpay.com",
            "https://nominatim.openstreetmap.org",
            "http://localhost:*",
            "ws://localhost:*",
          ],
          frameSrc: ["'self'", "https://api.razorpay.com"],
        },
      },
    }),
  );

  // ─── CORS ─────────────────────────────────────────────────────────────────
  const allowedOrigins = [
    process.env["FRONTEND_URL"] ?? "http://localhost:8081",
    "http://localhost:8081",
    "http://127.0.0.1:8081",
    "http://localhost:8082",
    "http://127.0.0.1:8082",
    "http://localhost:8083",
    "http://127.0.0.1:8083",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:19006",
    "http://127.0.0.1:19006",
    "exp://", // Expo Go
  ].filter(Boolean);

  const isDevOrTest = !isProduction() && isLocalDev();

  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no origin (mobile apps, curl, etc.)
        if (!origin) {
          return callback(null, true);
        }
        if (allowedOrigins.some((o) => origin.startsWith(o))) {
          return callback(null, true);
        }
        if (isDevOrTest) {
          try {
            const parsed = new URL(origin);
            const host = parsed.hostname;
            if (
              host === "localhost" ||
              host === "127.0.0.1" ||
              host.startsWith("192.168.") ||
              host.startsWith("172.20.") ||
              host.startsWith("10.")
            ) {
              return callback(null, true);
            }
          } catch {}
        }
        callback(new Error(`CORS: origin "${origin}" is not allowed.`));
      },
      credentials: true,
      methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
      allowedHeaders: [
        "Content-Type",
        "Authorization",
        "x-device-id",
        "x-platform",
        "x-device-model",
        "x-app-version",
        "x-admin-key",
        "x-admin-role",
        "x-request-id",
        "x-idempotency-key",
        "idempotency-key",
      ],
      exposedHeaders: ["x-request-id", "x-idempotency-key", "x-idempotency-replayed"],
      maxAge: 86400,
    }),
  );

  // ─── Request Correlation ID ────────────────────────────────────────────────
  app.use((req: Request & { requestId?: string }, res: Response, next: NextFunction) => {
    const incomingId = req.headers["x-request-id"];
    const correlationId =
      typeof incomingId === "string" && incomingId.trim().length > 0 && incomingId.trim().length <= 128
        ? incomingId.trim()
        : randomUUID();
    req.headers["x-request-id"] = correlationId;
    res.setHeader("x-request-id", correlationId);
    req.requestId = correlationId;
    next();
  });

  // ─── Raw body preservation for Razorpay webhook ───────────────────────────
  app.use(
    express.json({
      verify: (req: Request & { rawBody?: string }, _res, buf) => {
        req.rawBody = buf.toString("utf-8");
      },
    }),
  );

  // ─── Logging ──────────────────────────────────────────────────────────────
  app.use(requestLogger);

  // ─── Global rate limit ────────────────────────────────────────────────────
  const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req: Request) =>
      req.method === "OPTIONS" ||
      req.path === "/v1/health" ||
      req.path === "/v1/ready" ||
      req.path === "/v1/health/ready" ||
      isTestModeEnabled(),
    message: { error: "Too many requests. Please slow down." },
  });
  app.use(globalLimiter);

  // Tighter limit for write operations
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req: Request) => req.method === "OPTIONS" || isTestModeEnabled(),
    message: { error: "Too many requests. Please wait a moment." },
  });

  // ─── Health & Liveness ────────────────────────────────────────────────────
  app.get("/v1/health", (_req: Request, res: Response) => {
    const dbStateMap: Record<number, string> = {
      0: "disconnected",
      1: "connected",
      2: "connecting",
      3: "disconnecting",
    };
    const dbState = dbStateMap[mongoose.connection.readyState] ?? "unknown";
    const isDbHealthy = mongoose.connection.readyState === 1;

    res.status(isDbHealthy || !isProduction() ? 200 : 503).json({
      status: isDbHealthy ? "ok" : "degraded",
      timestamp: new Date().toISOString(),
      env: process.env["NODE_ENV"] ?? "development",
      uptimeSeconds: Math.floor(process.uptime()),
      database: {
        connected: isDbHealthy,
        state: dbState,
      },
      version: "0.0.1",
    });
  });

  // ─── Deep Readiness Probe ──────────────────────────────────────────────────
  const readinessHandler = async (_req: Request, res: Response): Promise<void> => {
    const isDbConnected = mongoose.connection.readyState === 1;
    let dbPingMs: number | null = null;

    if (isDbConnected && mongoose.connection.db) {
      try {
        const start = Date.now();
        await mongoose.connection.db.admin().ping();
        dbPingMs = Date.now() - start;
      } catch {
        dbPingMs = null;
      }
    }

    const isReady = isDbConnected && dbPingMs !== null;
    res.status(isReady ? 200 : 503).json({
      status: isReady ? "ready" : "not_ready",
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      checks: {
        database: {
          connected: isDbConnected,
          pingMs: dbPingMs,
        },
      },
    });
  };

  app.get("/v1/ready", readinessHandler);
  app.get("/v1/health/ready", readinessHandler);

  // ─── Idempotency Engine (QTE-07 / Master Spec 25.3) ────────────────────────
  app.use(idempotencyGuard);

  // ─── Public routes ────────────────────────────────────────────────────────
  app.use("/v1/auth", authRouter);
  app.use("/v1/service-areas", serviceAreasRouter);
  app.use("/v1/services", servicesRouter);
  app.use("/v1/availability", availabilityRouter);
  app.use("/v1/fulfilment-recovery", fulfilmentRecoveryRouter); // CDE-007 paid-booking recovery
  app.use("/v1/quotes", writeLimiter, quotesRouter);
  app.use("/v1/waitlist", writeLimiter, waitlistRouter);
  app.use("/v1/promotions", promotionsRouter);
  app.use("/v1/subscriptions", subscriptionsRouter);
  app.use("/v1/demand-pools", demandPoolsRouter);

  // ─── Authenticated routes ─────────────────────────────────────────────────
  app.use("/v1/bookings", writeLimiter, bookingsRouter);
  app.use("/v1/partner", partnerRouter);
  app.use("/v1/payments", paymentsRouter); // webhook has no auth, orders has requireAuth
  // Public, secret-free operator settings (announcement, instant-booking switch, support contact).
  app.get("/v1/config/public", async (_req: Request, res: Response) => {
    try {
      await connectMongo();
      res.set("cache-control", "public, max-age=30");
      res.json({ data: await getPublicSettings() });
    } catch {
      res.status(503).json({ error: "Configuration is temporarily unavailable." });
    }
  });
  app.use("/v1/user", userRouter);
  app.use("/v1/my", userRouter);
  app.use("/v1/me", userRouter);
  app.use("/v1/support", supportRouter);
  app.use("/v1/support", supportAgentRouter);
  app.use("/v1/safety", safetyRouter);
  app.use("/v1/webhooks", webhooksRouter);

  // ─── Admin portal & API ───────────────────────────────────────────────────
  app.get("/admin/config.js", (_req: Request, res: Response) => {
    if (isProduction() || !isLocalDev()) {
      res.type("application/javascript").send("window.__ADMIN_KEY__ = null;");
      return;
    }
    const devKey = process.env["ADMIN_API_KEY"] || "";
    res.type("application/javascript").send(`window.__ADMIN_KEY__ = ${JSON.stringify(devKey)};`);
  });
  app.use("/v1/admin", adminRouter);
  app.use("/admin", express.static(path.join(__dirname, "admin")));
  app.get("/admin", (_req: Request, res: Response) => {
    res.sendFile(path.join(__dirname, "admin/index.html"));
  });

  // ─── Worker App Download Portal & APK Distribution ───────────────────────
  app.use("/download", downloadRouter);
  app.use("/v1/download", downloadRouter);
  app.get("/worker", (req: Request, res: Response) => {
    const rawHost = req.headers.host || "localhost:4000";
    const host = rawHost.split(":")[0] || "localhost";
    res.redirect(workerWebLoginUrl(host));
  });

  // ─── 404 ──────────────────────────────────────────────────────────────────
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Route not found." });
  });

  // ─── Error handler (must be last) ─────────────────────────────────────────
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    errorHandler(err, req, res, next);
  });

  return app;
}
