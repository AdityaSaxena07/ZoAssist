/**
 * Environment and boot configuration validator for ZoAssist backend.
 * Enforces production security invariants and fail-fast startup checks.
 */

/**
 * Environment and boot configuration validator for ZoAssist backend.
 * Enforces production security invariants and fail-fast startup checks.
 */

export const DESIGNATED_DEMO_PHONE = "+919999999999";
export const DESIGNATED_DEMO_OTP = "123456";
/**
 * Dedicated phone of the seeded DEMO worker (seed/seed-demo-worker.ts). Deliberately different
 * from the customer demo phone and from every seeded real-looking partner.
 */
export const DESIGNATED_DEMO_PARTNER_PHONE = "+919000000001";

/**
 * Returns true if the environment is strictly production (including common alias "prod").
 */
export function isProduction(): boolean {
  const env = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  return env === "production" || env === "prod";
}

/**
 * Explicit set of permitted local development and testing environment names.
 * All other values (including unset, empty string, staging, qa, preview, etc.)
 * are treated as deployed environments and fail closed.
 */
const PERMITTED_LOCAL_DEV_ENVS = new Set(["development", "dev", "local", "test"]);

/**
 * Returns true if running in a verified local development or test environment.
 * Staging, preview, QA, unset, and deployed environments return false.
 */
export function isLocalDev(): boolean {
  if (isProduction()) return false;
  const env = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  return PERMITTED_LOCAL_DEV_ENVS.has(env);
}

/**
 * Returns true if test-mode operations are permitted.
 * Invariant: NEVER allowed in production, staging, QA, preview, or unset environments.
 * Strictly requires both:
 * 1. NODE_ENV explicitly set to a permitted local/test environment
 * 2. ZOASSIST_TEST_MODE=true
 */
export function isTestModeEnabled(): boolean {
  if (!isLocalDev()) {
    return false;
  }
  const testMode = (process.env["ZOASSIST_TEST_MODE"] ?? "").trim().toLowerCase();
  return testMode === "true";
}

/**
 * Canonical test/dev indicator. Enforces fail-closed behavior for unknown environments.
 */
export function isExplicitDevOrTest(): boolean {
  return isLocalDev();
}

/**
 * Authoritative check for the local-only demo OTP exception.
 * STRICT BOUNDARIES (Mandated by Product Owner):
 * 1. Only explicitly designated demo phone (+919999999999)
 * 2. Only local development / test environment
 * 3. Only when explicit test-mode setting is enabled
 * 4. Never for arbitrary customer or partner phone numbers
 * 5. Never in production, staging, preview, or deployed environments
 */
export function isLocalDemoOtpAllowed(phone?: string): boolean {
  if (!phone) return false;
  if (isProduction()) return false;
  if (!isTestModeEnabled()) return false;
  if (!isLocalDev()) return false;

  const clean = phone.replace(/[^\d+]/g, "");
  const normalized = clean.startsWith("+")
    ? clean
    : clean.length === 10
    ? `+91${clean}`
    : `+${clean}`;

  return normalized === DESIGNATED_DEMO_PHONE;
}

/**
 * Local-only demo login for the seeded DEMO worker. All must hold:
 * 1. not production, verified local/dev/test NODE_ENV, ZOASSIST_TEST_MODE=true;
 * 2. the exact designated demo worker phone;
 * 3. the stored PartnerProfile is flagged isDemoAccount (only the gated seed sets this).
 * The OTP challenge is still stored, attempt-limited, expiring and single-use; only its code is
 * the designated demo code instead of a random one. Real partners never qualify.
 */
export function isLocalDemoPartnerOtpAllowed(phone: string | undefined, partner: { isDemoAccount?: unknown } | null | undefined): boolean {
  if (!phone || !partner) return false;
  if (isProduction() || !isLocalDev() || !isTestModeEnabled()) return false;
  if (partner.isDemoAccount !== true) return false;
  const clean = phone.replace(/[^\d+]/g, "");
  const normalized = clean.startsWith("+") ? clean : clean.length === 10 ? `+91${clean}` : `+${clean}`;
  return normalized === DESIGNATED_DEMO_PARTNER_PHONE;
}

/**
 * Authoritative check for the local-only demo worker login exception.
 * STRICT BOUNDARIES:
 * 1. Only local development / test environment (NODE_ENV in permitted local dev envs)
 * 2. Only when explicit test-mode setting (ZOASSIST_TEST_MODE=true) is enabled
 * 3. Never in production, staging, preview, or deployed environments
 */
export function isLocalDemoPartnerLoginAllowed(): boolean {
  if (isProduction()) return false;
  if (!isLocalDev()) return false;
  if (!isTestModeEnabled()) return false;
  return true;
}

/** Development-only JWT signing secret. It is public (in source), so only local dev may use it. */
export const DEV_JWT_FALLBACK_SECRET =
  "zoassist-dev-only-secret-do-not-use-in-production-min-32-chars";

/**
 * Fallback values published in this repository. Their length passes a naive check,
 * so they are rejected by value outside local dev (JWT-01). The second entry mirrors
 * DEV_ADMIN_API_KEY_FALLBACK in routes/admin.ts.
 */
const PUBLISHED_FALLBACK_SECRETS = new Set([
  DEV_JWT_FALLBACK_SECRET,
  "zoassist-dev-admin-api-key-do-not-use-in-production-min-32-chars",
]);

const PLACEHOLDER_SECRET_PATTERN = /change[-_ ]?me|replace[-_ ]?me|placeholder|example|do[-_ ]not[-_ ]use/i;

/**
 * Returns why a secret is unfit for a deployed environment, or null when it is acceptable.
 * Never includes the secret itself in the reason.
 */
export function weakSecretReason(value: string): string | null {
  if (value.length < 32) return "missing or shorter than 32 characters";
  if (PUBLISHED_FALLBACK_SECRETS.has(value)) return "a development fallback value published in the source code";
  if (PLACEHOLDER_SECRET_PATTERN.test(value)) return "a placeholder value";
  if (new Set(value).size < 10) return "too repetitive (fewer than 10 distinct characters)";
  return null;
}

export interface ValidationOptions {
  exitOnFailure?: boolean;
}

/**
 * Validates critical environment variables required for secure backend operation.
 * Exits immediately (exit code 1) in production or unrecognized environments if
 * secrets do not satisfy minimum security thresholds or if dangerous flags are active.
 */
export function validateBootEnvironment(options: ValidationOptions = {}): boolean {
  const { exitOnFailure = true } = options;
  const prod = isProduction();
  const testMode = (process.env["ZOASSIST_TEST_MODE"] ?? "").trim().toLowerCase() === "true";

  // 0. Test Mode Fatal Rejection in Production (ENV-02)
  if (prod && testMode) {
    console.error(
      "FATAL: ZOASSIST_TEST_MODE=true is strictly prohibited in production. System refusing to boot.",
    );
    if (exitOnFailure) {
      process.exit(1);
    }
    return false;
  }

  // Staging / Deployed check: reject test mode shortcuts
  const rawEnv = (process.env["NODE_ENV"] ?? "").trim().toLowerCase();
  if ((rawEnv === "staging" || rawEnv === "stage" || rawEnv === "preview") && testMode) {
    console.error(
      `FATAL: ZOASSIST_TEST_MODE=true is not permitted in deployed environment "${rawEnv}". System refusing to boot.`,
    );
    if (exitOnFailure) {
      process.exit(1);
    }
    return false;
  }

  const devOrTest = isExplicitDevOrTest();

  const fail = (message: string): boolean => {
    console.error(message);
    if (exitOnFailure) {
      process.exit(1);
    }
    return false;
  };

  // Deployed environments (production, staging, or any non-local NODE_ENV):
  // secrets must be strong and unpublished, and money/data secrets must exist (JWT-01, JWT-04).
  if (!devOrTest) {
    const envLabel = prod ? "production" : `deployed environment "${rawEnv}"`;
    for (const name of ["JWT_SECRET", "ADMIN_API_KEY", "QUOTE_SECRET"]) {
      const reason = weakSecretReason((process.env[name] ?? "").trim());
      if (reason) {
        return fail(`FATAL: ${name} is ${reason}. A strong, unique secret is required in ${envLabel}. System refusing to boot.`);
      }
    }

    if (!(process.env["MONGODB_URI"] ?? "").trim()) {
      return fail(`FATAL: MONGODB_URI is required in ${envLabel}. System refusing to boot.`);
    }

    const razorpayVars = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"];
    const razorpaySet = razorpayVars.filter((name) => (process.env[name] ?? "").trim());
    if (razorpaySet.length > 0 && razorpaySet.length < razorpayVars.length) {
      const missing = razorpayVars.filter((name) => !razorpaySet.includes(name)).join(", ");
      return fail(`FATAL: Incomplete Razorpay configuration in ${envLabel}. Missing: ${missing}. System refusing to boot.`);
    }
    if (razorpaySet.length === 0) {
      console.warn(
        `[PAY-WARN] Razorpay is not configured in ${envLabel}. Online payments will fail closed with HTTP 503.`,
      );
    }
    const keyId = (process.env["RAZORPAY_KEY_ID"] ?? "").trim();
    if (prod && keyId.startsWith("rzp_test_")) {
      return fail("FATAL: Razorpay test keys (rzp_test_) are not permitted in production. System refusing to boot.");
    }
  }

  // Local/dev/test: a live key would charge real cards. The gateway refuses it at runtime
  // (lib/razorpay.ts getPaymentGatewayStatus); say so loudly at boot too.
  if (devOrTest && (process.env["RAZORPAY_KEY_ID"] ?? "").trim().startsWith("rzp_live_")) {
    console.warn(
      "[PAY-WARN] A live Razorpay key (rzp_live_) is set outside production. It is refused; online payments return HTTP 503 until you use rzp_test_ keys.",
    );
  }

  // 1. JWT_SECRET Validation
  const rawJwt = process.env["JWT_SECRET"];
  const jwtSecret = typeof rawJwt === "string" ? rawJwt.trim() : "";

  if (jwtSecret.length < 32) {
    if (prod) {
      console.error(
        "FATAL: JWT_SECRET environment variable is missing or shorter than 32 characters in production.",
      );
      if (exitOnFailure) {
        process.exit(1);
      }
      return false;
    }

    if (!devOrTest) {
      console.error(
        `FATAL: Unrecognized NODE_ENV "${process.env["NODE_ENV"] ?? ""}" requires an explicit JWT_SECRET of at least 32 characters.`,
      );
      if (exitOnFailure) {
        process.exit(1);
      }
      return false;
    }

    console.warn(
      "[DEV-WARN] JWT_SECRET is not configured or is under 32 characters. Using insecure development fallback secret. DO NOT USE IN PRODUCTION.",
    );
  }

  // 2. ADMIN_API_KEY Validation
  const rawAdminKey = process.env["ADMIN_API_KEY"];
  const adminKey = typeof rawAdminKey === "string" ? rawAdminKey.trim() : "";

  if (adminKey.length < 32) {
    if (prod) {
      console.error(
        "FATAL: ADMIN_API_KEY environment variable is missing or shorter than 32 characters in production.",
      );
      if (exitOnFailure) {
        process.exit(1);
      }
      return false;
    }

    if (!devOrTest) {
      console.error(
        `FATAL: Unrecognized NODE_ENV "${process.env["NODE_ENV"] ?? ""}" requires an explicit ADMIN_API_KEY of at least 32 characters.`,
      );
      if (exitOnFailure) {
        process.exit(1);
      }
      return false;
    }

    console.warn(
      "[DEV-WARN] ADMIN_API_KEY is not configured or is under 32 characters. Admin endpoints will permit dev fallback key. DO NOT USE IN PRODUCTION.",
    );
  }

  // 3. Firebase Admin SDK Configuration Validation
  const fbProjectId = (process.env["FIREBASE_ADMIN_PROJECT_ID"] ?? "").trim();
  const fbClientEmail = (process.env["FIREBASE_ADMIN_CLIENT_EMAIL"] ?? "").trim();
  const fbPrivateKey = (process.env["FIREBASE_ADMIN_PRIVATE_KEY"] ?? "").trim();

  const firebaseVars = [
    { name: "FIREBASE_ADMIN_PROJECT_ID", set: Boolean(fbProjectId) },
    { name: "FIREBASE_ADMIN_CLIENT_EMAIL", set: Boolean(fbClientEmail) },
    { name: "FIREBASE_ADMIN_PRIVATE_KEY", set: Boolean(fbPrivateKey) },
  ];

  const setVars = firebaseVars.filter((v) => v.set);
  const isPartiallyConfigured = setVars.length > 0 && setVars.length < firebaseVars.length;

  if (isPartiallyConfigured) {
    const missing = firebaseVars
      .filter((v) => !v.set)
      .map((v) => v.name)
      .join(", ");
    console.error(
      `FATAL: Incomplete Firebase Admin configuration. Missing required variables: ${missing}. To enable Firebase, all 3 variables must be configured.`,
    );
    if (exitOnFailure) {
      process.exit(1);
    }
    return false;
  }

  if (setVars.length === 0 && prod) {
    console.warn(
      "[AUTH-WARN] Firebase Admin SDK is not configured in production. /v1/auth/firebase-session will fail-closed with HTTP 503.",
    );
  }

  return true;
}

/**
 * Helper to check whether Firebase Admin credentials are fully populated.
 */
export function isFirebaseConfigured(): boolean {
  const pId = (process.env["FIREBASE_ADMIN_PROJECT_ID"] ?? "").trim();
  const email = (process.env["FIREBASE_ADMIN_CLIENT_EMAIL"] ?? "").trim();
  const key = (process.env["FIREBASE_ADMIN_PRIVATE_KEY"] ?? "").trim();
  return Boolean(pId && email && key);
}

