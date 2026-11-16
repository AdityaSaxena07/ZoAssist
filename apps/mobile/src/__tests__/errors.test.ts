import { normalizeError, getSafeErrorMessage, AppError } from "../lib/errors";

describe("ZoAssist Centralized Error Normalizer", () => {
  it("normalizes network disconnection to a customer-friendly offline message", () => {
    const rawError = new Error("Network request failed");
    const normalized = normalizeError(rawError);

    expect(normalized).toBeInstanceOf(AppError);
    expect(normalized.code).toBe("OFFLINE");
    expect(normalized.userMessage).toBe("You're offline. Check your internet connection and try again.");
    expect(normalized.actionLabel).toBe("Try Again");
    expect(normalized.correlationId).toMatch(/^ZA-[A-Z0-9]+$/);
  });

  it("normalizes HTTP 500 server error and redacts stack traces from customer message", () => {
    const rawError = {
      message: "Internal Server Error: MongoError at /app/server.js:42:12",
      status: 500,
    };
    const normalized = normalizeError(rawError);

    expect(normalized.code).toBe("SERVER_ERROR");
    expect(normalized.userMessage).toBe("We couldn't complete that request right now. Please try again shortly.");
    // Technical message is preserved in internalDetails for developer logs, never in userMessage
    expect(normalized.userMessage).not.toContain("MongoError");
    expect(normalized.userMessage).not.toContain("server.js");
  });

  it("normalizes HTTP 401 and expired sessions into actionable sign-in instructions", () => {
    const rawError = { message: "jwt expired", status: 401 };
    const normalized = normalizeError(rawError);

    expect(normalized.code).toBe("SESSION_EXPIRED");
    expect(normalized.userMessage).toBe("Your session has expired. Please sign in again to continue.");
    expect(normalized.actionLabel).toBe("Sign In");
  });

  it("normalizes HTTP 429 rate limit cooldown messages cleanly", () => {
    const rawError = {
      message: "Please wait 45 seconds before requesting a new OTP.",
      status: 429,
    };
    const normalized = normalizeError(rawError);

    expect(normalized.code).toBe("OTP_RATE_LIMITED");
    expect(normalized.userMessage).toContain("45 seconds");
  });

  it("normalizes incorrect and expired OTP codes into clear user feedback", () => {
    const incorrect = normalizeError(new Error("Incorrect OTP. 2 attempts remaining."));
    expect(incorrect.code).toBe("OTP_INVALID");
    expect(incorrect.userMessage).toBe("That code doesn't match. Check the 6-digit code and try again.");

    const expired = normalizeError(new Error("OTP has expired. Please request a new code."));
    expect(expired.code).toBe("OTP_EXPIRED");
    expect(expired.userMessage).toBe("This verification code has expired. Please request a new code.");
  });

  it("normalizes location permission denials into manual address guidance", () => {
    const denied = normalizeError(new Error("Location permission denied by user"), "location_permission");
    expect(denied.code).toBe("LOCATION_DENIED");
    expect(denied.userMessage).toBe("Location access is turned off. Enter your address manually or enable location access in Settings.");
    expect(denied.actionLabel).toBe("Enter Manually");
  });

  it("never leaks raw JavaScript runtime exceptions (TypeError) to the customer", () => {
    const typeError = new TypeError("Cannot read properties of undefined (reading 'token')");
    const safeMsg = getSafeErrorMessage(typeError);

    expect(safeMsg).not.toContain("TypeError");
    expect(safeMsg).not.toContain("undefined");
    expect(safeMsg).not.toContain("token");
    expect(safeMsg).toBe("We couldn't complete that request right now. Please try again.");
  });
});
