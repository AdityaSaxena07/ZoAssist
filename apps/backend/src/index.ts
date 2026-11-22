import "dotenv/config";
import { validateBootEnvironment } from "./lib/env-validator.js";
import { createApp } from "./app.js";
import { logger } from "./middleware/logging.js";
import { connectMongo } from "./lib/mongodb.js";
import { getPaymentGatewayStatus } from "./lib/razorpay.js";
import { startAssignmentSweeper, stopAssignmentSweeper } from "./services/partner-assignment.js";
import { startFulfilmentRecoverySweeper, stopFulfilmentRecoverySweeper } from "./services/fulfilment-recovery.js"; // CDE-007
import { startRefundReconciler, stopRefundReconciler } from "./services/refund-execution.js"; // CDE-009

validateBootEnvironment();

const PORT = parseInt(process.env["PORT"] ?? "4000", 10);
const app = createApp();

async function start() {
  try {
    // Attempt MongoDB connection on startup
    if (process.env["MONGODB_URI"]) {
      await connectMongo();
      logger.info("MongoDB connected.");
      startAssignmentSweeper();
      startFulfilmentRecoverySweeper();
      startRefundReconciler();
    } else {
      logger.warn("MONGODB_URI not set — database features will error at runtime.");
    }

    const server = app.listen(PORT, () => {
      logger.info(`ZoAssist backend running on http://localhost:${PORT}/v1`);
      logger.info(`Health: http://localhost:${PORT}/v1/health`);
      logger.info(`Test mode: ${process.env["ZOASSIST_TEST_MODE"] === "true"} (demo OTP only; never waives payment)`);
      // One unambiguous line about online payment, so a missing or mis-moded key is never silent.
      const pay = getPaymentGatewayStatus();
      if (pay.configured) {
        logger.info(`Online payments: ENABLED · Razorpay ${pay.mode === "test" ? "TEST (sandbox, no real money)" : "LIVE"}`);
      } else {
        logger.warn(`Online payments: DISABLED (${pay.code}) · ${pay.reason} Checkout will refuse to take payment. Setup: docs/engineering/payments-sandbox-setup.md`);
      }
    });

    const shutdown = () => {
      logger.info("Graceful shutdown initiated...");
      stopAssignmentSweeper();
      stopFulfilmentRecoverySweeper();
      stopRefundReconciler();
      server.close(() => {
        logger.info("Server closed.");
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (err) {
    logger.error(err, "Failed to start server.");
    process.exit(1);
  }
}

void start();
