import "dotenv/config";
import { validateBootEnvironment } from "./lib/env-validator.js";
import { createApp } from "./app.js";
import { logger } from "./middleware/logging.js";
import { connectMongo } from "./lib/mongodb.js";

validateBootEnvironment();

const PORT = parseInt(process.env["PORT"] ?? "4000", 10);
const app = createApp();

async function start() {
  try {
    // Attempt MongoDB connection on startup
    if (process.env["MONGODB_URI"]) {
      await connectMongo();
      logger.info("MongoDB connected.");
    } else {
      logger.warn("MONGODB_URI not set — database features will error at runtime.");
    }

    app.listen(PORT, () => {
      logger.info(`ZoAssist backend running on http://localhost:${PORT}/v1`);
      logger.info(`Health: http://localhost:${PORT}/v1/health`);
      logger.info(`Test mode: ${process.env["ZOASSIST_TEST_MODE"] === "true"}`);
    });
  } catch (err) {
    logger.error(err, "Failed to start server.");
    process.exit(1);
  }
}

void start();
