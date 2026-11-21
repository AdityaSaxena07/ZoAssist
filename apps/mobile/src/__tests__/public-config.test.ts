/** TSK-PAYMENT-WORKER-UX-001 · P4: customer app reads operator settings with safe fallbacks. */
jest.mock("@/lib/api", () => ({ configApi: { getPublic: jest.fn() } }));
import { DEFAULT_PUBLIC_CONFIG, parsePublicConfig } from "../lib/public-config";

describe("parsePublicConfig", () => {
  it("falls back to safe defaults when config is missing", () => {
    expect(parsePublicConfig(undefined)).toEqual(DEFAULT_PUBLIC_CONFIG);
    expect(parsePublicConfig({})).toEqual(DEFAULT_PUBLIC_CONFIG);
  });

  it("shows an announcement only when enabled AND it has text", () => {
    expect(parsePublicConfig({ "ops.announcement.enabled": true, "ops.announcement.message": "  " }).announcement.enabled).toBe(false);
    const c = parsePublicConfig({ "ops.announcement.enabled": true, "ops.announcement.message": "Rain delays", "ops.announcement.tone": "warning" });
    expect(c.announcement).toEqual({ enabled: true, message: "Rain delays", tone: "warning" });
  });

  it("only an explicit false pauses instant bookings; unknown tones fall back to info", () => {
    expect(parsePublicConfig({ "bookings.instantBookingEnabled": false }).instantBookingEnabled).toBe(false);
    expect(parsePublicConfig({ "bookings.instantBookingEnabled": "no" }).instantBookingEnabled).toBe(true);
    expect(parsePublicConfig({ "ops.announcement.tone": "<b>" }).announcement.tone).toBe("info");
  });

  it("passes support contact through", () => {
    expect(parsePublicConfig({ "support.phone": "+919812345678", "support.hours": "9–6" }).support).toEqual({ phone: "+919812345678", hours: "9–6" });
  });
});
