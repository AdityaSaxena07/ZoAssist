import type { Request, Response, NextFunction } from "express";
import pino from "pino";

export const logger = pino({
  ...(process.env["NODE_ENV"] !== "production"
    ? { transport: { target: "pino-pretty", options: { colorize: true } } }
    : {}),
  level: process.env["LOG_LEVEL"] ?? "info",
});

/**
 * HTTP request logger middleware.
 */
export function requestLogger(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const start = Date.now();
  res.on("finish", () => {
    const requestId = (req as any).requestId || req.headers["x-request-id"];
    logger.info(
      {
        requestId,
        method: req.method,
        url: req.originalUrl,
        status: res.statusCode,
        durationMs: Date.now() - start,
        ip: req.ip,
      },
      `${req.method} ${req.originalUrl} ${res.statusCode}`,
    );
  });
  next();
}

/**
 * Global error handler — returns structured JSON, never stack traces.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: NextFunction,
): void {
  const message = err instanceof Error ? err.message : "An unexpected error occurred.";
  const requestId = (req as any).requestId || req.headers["x-request-id"];
  logger.error({ err, url: req.originalUrl, requestId }, message);
  const status =
    message.includes("configured") ? 503
    : message.includes("Unauthorized") || message.includes("token") ? 401
    : message.includes("Forbidden") ? 403
    : message.includes("not found") || message.includes("Not found") ? 404
    : message.includes("stale") || message.includes("expired") || message.includes("mismatch") ? 409
    : 500;
  res.status(status).json({
    error: message,
    ...(requestId ? { requestId } : {}),
  });
}
