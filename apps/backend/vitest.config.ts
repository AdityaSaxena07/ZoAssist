import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    env: {
      QUOTE_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
      JWT_SECRET: "test-jwt-secret-minimum-32-characters-configured-for-vitest",
      ADMIN_API_KEY: "test-admin-api-key-minimum-32-characters-configured-for-vitest",
      FIREBASE_ADMIN_PROJECT_ID: "zoassist-vitest-project",
      FIREBASE_ADMIN_CLIENT_EMAIL: "firebase-adminsdk@zoassist-vitest.iam.gserviceaccount.com",
      FIREBASE_ADMIN_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC6\\n-----END PRIVATE KEY-----\\n",
      MONGODB_DB_NAME: process.env.MONGODB_DB_NAME || "zoassist_e2e",
      MONGODB_URI: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist_e2e",
    },
    include: ["src/**/*.test.ts"],
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.ts"],
      exclude: ["src/seed/**", "src/index.ts"],
    },
  },
});
