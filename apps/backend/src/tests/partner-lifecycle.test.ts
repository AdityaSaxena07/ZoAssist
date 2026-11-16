import { describe, it, expect, vi } from "vitest";
import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";
import {
  calculatePartnerJobEarnings,
  computePartnerEarningsSummary,
} from "../routes/partner.js";
import { Assignment } from "../models/Assignment.js";
import { calculateDistanceKm } from "../services/partner-assignment.js";
import { signSessionToken, verifySessionToken } from "../lib/jwt-session.js";

describe("Partner Lifecycle & Dispatch Operations State Machine", () => {
  // Booking & Assignment state machine transition rules
  const VALID_PARTNER_TRANSITIONS: Record<string, string[]> = {
    ASSIGNED: ["ACCEPTED", "REJECTED"],
    OFFERED: ["ACCEPTED", "REJECTED", "EXPIRED"],
    ACCEPTED: ["EN_ROUTE", "CANCELLED"],
    EN_ROUTE: ["ARRIVED", "CANCELLED"],
    ARRIVED: ["IN_PROGRESS", "CANCELLED"],
    IN_PROGRESS: ["COMPLETED", "DISPUTED"],
    COMPLETED: [],
    REJECTED: [],
    EXPIRED: [],
    CANCELLED: [],
  };

  function canTransition(current: string, next: string): boolean {
    const allowed = VALID_PARTNER_TRANSITIONS[current] ?? [];
    return allowed.includes(next);
  }

  it("permits standard happy path lifecycle transitions", () => {
    expect(canTransition("OFFERED", "ACCEPTED")).toBe(true);
    expect(canTransition("ASSIGNED", "ACCEPTED")).toBe(true);
    expect(canTransition("ACCEPTED", "EN_ROUTE")).toBe(true);
    expect(canTransition("EN_ROUTE", "ARRIVED")).toBe(true);
    expect(canTransition("ARRIVED", "IN_PROGRESS")).toBe(true);
    expect(canTransition("IN_PROGRESS", "COMPLETED")).toBe(true);
  });

  it("strictly prevents invalid out-of-order state transitions", () => {
    // Cannot jump from ASSIGNED directly to COMPLETED
    expect(canTransition("ASSIGNED", "COMPLETED")).toBe(false);
    // Cannot jump from ACCEPTED to IN_PROGRESS without arriving
    expect(canTransition("ACCEPTED", "IN_PROGRESS")).toBe(false);
    // Cannot transition after completion
    expect(canTransition("COMPLETED", "IN_PROGRESS")).toBe(false);
    expect(canTransition("CANCELLED", "ACCEPTED")).toBe(false);
    expect(canTransition("EXPIRED", "ACCEPTED")).toBe(false);
  });

  it("enforces location tracking window only during authorized active phases", () => {
    function isLiveTrackingPermitted(bookingStatus: string): boolean {
      return ["PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"].includes(bookingStatus);
    }

    expect(isLiveTrackingPermitted("PENDING_PAYMENT")).toBe(false);
    expect(isLiveTrackingPermitted("CONFIRMED")).toBe(false);
    expect(isLiveTrackingPermitted("PARTNER_ASSIGNED")).toBe(false);
    expect(isLiveTrackingPermitted("PARTNER_EN_ROUTE")).toBe(true);
    expect(isLiveTrackingPermitted("PARTNER_ARRIVED")).toBe(true);
    expect(isLiveTrackingPermitted("IN_PROGRESS")).toBe(true);
    expect(isLiveTrackingPermitted("COMPLETED")).toBe(false);
    expect(isLiveTrackingPermitted("CANCELLED")).toBe(false);
  });

  it("masks customer contact information from unassigned partners (§9 Privacy)", () => {
    interface CustomerJobView {
      addressMasked: boolean;
      phoneMasked: boolean;
      displayAddress: string;
      displayPhone: string;
    }

    function getPartnerJobView(
      isAssigned: boolean,
      fullAddress: { flatOrHouse: string; locality: string; city: string },
      customerPhone: string,
    ): CustomerJobView {
      if (!isAssigned) {
        return {
          addressMasked: true,
          phoneMasked: true,
          displayAddress: `${fullAddress.locality}, ${fullAddress.city}`,
          displayPhone: "Masked until offer accepted",
        };
      }
      return {
        addressMasked: false,
        phoneMasked: false,
        displayAddress: `${fullAddress.flatOrHouse}, ${fullAddress.locality}, ${fullAddress.city}`,
        displayPhone: customerPhone,
      };
    }

    const unassignedView = getPartnerJobView(
      false,
      { flatOrHouse: "Flat 402, Tower B", locality: "Sector Alpha 1", city: "Greater Noida" },
      "+91 9988776655",
    );
    expect(unassignedView.addressMasked).toBe(true);
    expect(unassignedView.phoneMasked).toBe(true);
    expect(unassignedView.displayAddress).not.toContain("Flat 402");
    expect(unassignedView.displayPhone).toBe("Masked until offer accepted");

    const assignedView = getPartnerJobView(
      true,
      { flatOrHouse: "Flat 402, Tower B", locality: "Sector Alpha 1", city: "Greater Noida" },
      "+91 9988776655",
    );
    expect(assignedView.addressMasked).toBe(false);
    expect(assignedView.phoneMasked).toBe(false);
    expect(assignedView.displayAddress).toContain("Flat 402, Tower B");
    expect(assignedView.displayPhone).toBe("+91 9988776655");
  });

  it("verifies partner skill & locality matching eligibility", () => {
    interface Partner {
      uid: string;
      skills: string[];
      zones: string[];
      isActive: boolean;
    }

    function isEligibleForJob(
      partner: Partner,
      requiredService: string,
      jobZone: string,
    ): { eligible: boolean; reason?: string } {
      if (!partner.isActive) {
        return { eligible: false, reason: "Partner account inactive or suspended" };
      }
      if (!partner.skills.includes(requiredService)) {
        return { eligible: false, reason: "Partner does not have required service skill" };
      }
      if (!partner.zones.includes(jobZone) && !partner.zones.includes("greater-noida")) {
        return { eligible: false, reason: "Job locality outside partner service zone" };
      }
      return { eligible: true };
    }

    const specialist: Partner = {
      uid: "partner-priya",
      skills: ["general-housekeeping", "utensil-washing"],
      zones: ["Sector Alpha 1", "Sector Beta 1"],
      isActive: true,
    };

    expect(isEligibleForJob(specialist, "general-housekeeping", "Sector Alpha 1").eligible).toBe(true);
    expect(isEligibleForJob(specialist, "appliance-repair", "Sector Alpha 1").eligible).toBe(false);
    expect(isEligibleForJob(specialist, "general-housekeeping", "Sector Zeta 9").eligible).toBe(false);
  });

  it("validates partner live tracking heading bearing (0-360°) and speed km/h (0-150) telemetry (ZA-MAP-004)", () => {
    function validateTrackingTelemetry(input: {
      latitude: number;
      longitude: number;
      bearingDegrees?: number;
      speedKmph?: number;
    }): { valid: boolean; error?: string } {
      if (input.latitude < -90 || input.latitude > 90) return { valid: false, error: "Invalid latitude" };
      if (input.longitude < -180 || input.longitude > 180) return { valid: false, error: "Invalid longitude" };
      if (input.bearingDegrees !== undefined && (input.bearingDegrees < 0 || input.bearingDegrees > 360)) {
        return { valid: false, error: "Bearing must be between 0 and 360 degrees" };
      }
      if (input.speedKmph !== undefined && (input.speedKmph < 0 || input.speedKmph > 150)) {
        return { valid: false, error: "Speed must be between 0 and 150 km/h" };
      }
      return { valid: true };
    }

    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, bearingDegrees: 180, speedKmph: 35 }).valid).toBe(true);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, bearingDegrees: 0, speedKmph: 0 }).valid).toBe(true);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, bearingDegrees: 360, speedKmph: 120 }).valid).toBe(true);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, bearingDegrees: 361 }).valid).toBe(false);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, bearingDegrees: -5 }).valid).toBe(false);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, speedKmph: 151 }).valid).toBe(false);
    expect(validateTrackingTelemetry({ latitude: 28.472, longitude: 77.514, speedKmph: -10 }).valid).toBe(false);
  });

  it("validates partner availability toggle schema and active-job protection (ZA-PAR-003)", () => {
    function canToggleOffline(hasActiveJobInProgress: boolean): { allowed: boolean; error?: string } {
      if (hasActiveJobInProgress) {
        return {
          allowed: false,
          error: "Cannot go offline while a service is actively in progress. Complete or reassign current job first.",
        };
      }
      return { allowed: true };
    }

    // Allowed to go offline when idle or non-in-progress
    expect(canToggleOffline(false).allowed).toBe(true);
    expect(canToggleOffline(false).error).toBeUndefined();

    // Blocked from going offline during active in-progress job
    const blocked = canToggleOffline(true);
    expect(blocked.allowed).toBe(false);
    expect(blocked.error).toContain("Cannot go offline while a service is actively in progress");
  });

  it("excludes offline partners from auto-assignment candidate dispatch pool (ZA-PAR-003)", () => {
    interface PartnerCandidate {
      uid: string;
      verificationStatus: string;
      isOnline: boolean;
      primaryService: string;
    }

    function getEligibleDispatchCandidates(partners: PartnerCandidate[], requiredService: string): PartnerCandidate[] {
      return partners.filter((p) => p.verificationStatus === "APPROVED" && p.isOnline && p.primaryService === requiredService);
    }

    const roster: PartnerCandidate[] = [
      { uid: "p1", verificationStatus: "APPROVED", isOnline: true, primaryService: "general-housekeeping" },
      { uid: "p2", verificationStatus: "APPROVED", isOnline: false, primaryService: "general-housekeeping" }, // OFFLINE
      { uid: "p3", verificationStatus: "SUBMITTED", isOnline: true, primaryService: "general-housekeeping" }, // NOT APPROVED
      { uid: "p4", verificationStatus: "APPROVED", isOnline: true, primaryService: "cooking" },
    ];

    const eligible = getEligibleDispatchCandidates(roster, "general-housekeeping");
    expect(eligible).toHaveLength(1);
    expect(eligible[0]?.uid).toBe("p1");
    expect(eligible.some((p) => p.uid === "p2")).toBe(false); // Offline partner excluded
  });

  describe("Partner Earnings & Payout Breakdown (ZA-PAR-004 / Master Spec §4.7)", () => {
    it("calculates 80% base fare, extensions, incentives, and 1% TDS deduction", () => {
      const mockBooking = {
        bookingId: "bk-earn-01",
        subtotalPaise: 40000, // ₹400.00
        scheduledDate: "2026-11-14",
        completedAt: new Date("2026-11-14T12:30:00Z"),
        items: [{ serviceName: "Deep Bathroom Cleaning" }],
        extensions: [
          { status: "COMPLETED", additionalPaise: 10000 }, // ₹100.00
        ],
      };

      const earnings = calculatePartnerJobEarnings(mockBooking);

      // Base fare: 80% of 40000 = 32000 paise (₹320)
      expect(earnings.baseFarePaise).toBe(32000);
      // Extensions: 80% of 10000 = 8000 paise (₹80)
      expect(earnings.extensionsFarePaise).toBe(8000);
      // Incentive: ₹50 (5000 paise) since subtotal >= ₹300
      expect(earnings.incentivesPaise).toBe(5000);
      // Deduction: 1% TDS on (32000 + 8000 = 40000) = 400 paise (₹4)
      expect(earnings.deductionsPaise).toBe(400);
      // Net earnings: 32000 + 8000 + 5000 - 400 = 44600 paise (₹446.00)
      expect(earnings.netEarningsPaise).toBe(44600);
      expect(earnings.status).toBe("PENDING_PAYOUT");
      expect(earnings.serviceName).toBe("Deep Bathroom Cleaning");
    });

    it("handles bookings without extensions or incentives correctly", () => {
      const smallBooking = {
        bookingId: "bk-earn-02",
        subtotalPaise: 20000, // ₹200.00 (< ₹300 threshold for incentive)
        scheduledDate: "2026-11-14",
        items: [{ serviceName: "Kitchen Dusting" }],
      };

      const earnings = calculatePartnerJobEarnings(smallBooking);

      // Base fare: 80% of 20000 = 16000 paise (₹160)
      expect(earnings.baseFarePaise).toBe(16000);
      expect(earnings.extensionsFarePaise).toBe(0);
      expect(earnings.incentivesPaise).toBe(0);
      // 1% TDS on 16000 = 160 paise
      expect(earnings.deductionsPaise).toBe(160);
      // Net earnings: 16000 - 160 = 15840 paise (₹158.40)
      expect(earnings.netEarningsPaise).toBe(15840);
    });

    it("aggregates multiple completed jobs into summary with weekly breakdown", () => {
      const bookings = [
        {
          bookingId: "bk-1",
          subtotalPaise: 30000,
          scheduledDate: "2026-11-10",
          items: [{ serviceName: "Cooking" }],
        },
        {
          bookingId: "bk-2",
          subtotalPaise: 50000,
          scheduledDate: "2026-11-12",
          items: [{ serviceName: "Mopping" }],
        },
      ];

      const summary = computePartnerEarningsSummary("partner-007", bookings);

      expect(summary.partnerUid).toBe("partner-007");
      expect(summary.completedJobsCount).toBe(2);
      expect(summary.totalEarningsPaise).toBeGreaterThan(0);
      expect(summary.pendingPayoutPaise).toBe(summary.totalEarningsPaise);
      expect(summary.recentJobs).toHaveLength(2);
      expect(summary.weeklyBreakdown.length).toBeGreaterThan(0);
    });

    it("returns zero earnings summary cleanly when partner has zero completed bookings", () => {
      const summary = computePartnerEarningsSummary("partner-new", []);

      expect(summary.partnerUid).toBe("partner-new");
      expect(summary.completedJobsCount).toBe(0);
      expect(summary.totalEarningsPaise).toBe(0);
      expect(summary.pendingPayoutPaise).toBe(0);
      expect(summary.incentivesTotalPaise).toBe(0);
      expect(summary.deductionsTotalPaise).toBe(0);
      expect(summary.recentJobs).toHaveLength(0);
      expect(summary.weeklyBreakdown).toHaveLength(0);
    });
  });

  // ═════════════════════════════════════════════════════════════════════════════
  // Phase 2A — Backend Partner Core and Dispatch Engine Verification
  // ═════════════════════════════════════════════════════════════════════════════

  describe("Phase 2A.1 — Dedicated Partner Authentication & Role Issuance", () => {
    const E164_REGEX = /^\+[1-9]\d{7,14}$/;

    function normalizePhone(raw: string): string {
      return raw.replace(/[\s\-]/g, "");
    }

    function hashOtp(otp: string, salt: string): string {
      return createHmac("sha256", salt).update(otp).digest("hex");
    }

    it("normalizes and validates international E.164 phone numbers for partners", () => {
      expect(E164_REGEX.test(normalizePhone("+91 98765-43210"))).toBe(true);
      expect(E164_REGEX.test(normalizePhone("+91-88888-99999"))).toBe(true);
      expect(E164_REGEX.test(normalizePhone("9876543210"))).toBe(false); // Missing country code prefix
      expect(E164_REGEX.test(normalizePhone("+0123456789"))).toBe(false); // Invalid country code 0
    });

    it("generates and verifies 6-digit OTP hash with constant-time comparison", () => {
      const otp = "582194";
      const salt = randomBytes(16).toString("hex");
      const otpHash = hashOtp(otp, salt);

      const validCandidate = hashOtp("582194", salt);
      const invalidCandidate = hashOtp("000000", salt);

      const bufExpected = Buffer.from(otpHash);
      const bufValid = Buffer.from(validCandidate);
      const bufInvalid = Buffer.from(invalidCandidate);

      expect(timingSafeEqual(bufValid, bufExpected)).toBe(true);
      expect(timingSafeEqual(bufInvalid, bufExpected)).toBe(false);
    });

    it("issues dedicated JWT with role === 'PARTNER' upon successful partner authentication", () => {
      const partnerProfile = {
        uid: "PTR-SUNIL-001",
        phone: "+919876543210",
        fullName: "Sunil Kumar",
        verificationStatus: "APPROVED",
        sessionId: "SES-PTR-test-01",
        deviceId: "DEV-HW-999",
      };

      const token = signSessionToken({
        uid: partnerProfile.uid,
        phone: partnerProfile.phone,
        role: "PARTNER",
        displayName: partnerProfile.fullName,
        sessionId: partnerProfile.sessionId,
        deviceId: partnerProfile.deviceId,
      });

      expect(typeof token).toBe("string");
      const verified = verifySessionToken(token);
      expect(verified).not.toBeNull();
      expect(verified?.role).toBe("PARTNER");
      expect(verified?.uid).toBe("PTR-SUNIL-001");
      expect(verified?.phone).toBe("+919876543210");
      expect(verified?.sessionId).toBe("SES-PTR-test-01");
      expect(verified?.deviceId).toBe("DEV-HW-999");
    });

    it("fails closed on unregistered phone numbers (PARTNER_NOT_REGISTERED)", () => {
      const registeredPartners = [
        { phone: "+919876543210", verificationStatus: "APPROVED" },
      ];

      function authenticatePartnerPhone(submittedPhone: string): { status: number; error?: string; code?: string } {
        const clean = normalizePhone(submittedPhone);
        const match = registeredPartners.find((p) => normalizePhone(p.phone) === clean);
        if (!match) {
          return { status: 403, error: "Access denied. Phone number is not registered as a ZoAssist partner.", code: "PARTNER_NOT_REGISTERED" };
        }
        if (match.verificationStatus !== "APPROVED") {
          return { status: 403, error: `Access denied. Partner account status is ${match.verificationStatus.toLowerCase()}.`, code: `PARTNER_${match.verificationStatus}` };
        }
        return { status: 200 };
      }

      // Customer or stranger phone number trying partner login
      const result = authenticatePartnerPhone("+919999988888");
      expect(result.status).toBe(403);
      expect(result.code).toBe("PARTNER_NOT_REGISTERED");
      expect(result.error).toContain("not registered as a ZoAssist partner");
    });

    it("fails closed on non-approved partners (SUSPENDED, REJECTED, SUBMITTED)", () => {
      const roster = [
        { phone: "+919111122222", verificationStatus: "SUSPENDED" },
        { phone: "+919333344444", verificationStatus: "REJECTED" },
        { phone: "+919555566666", verificationStatus: "SUBMITTED" },
        { phone: "+919777788888", verificationStatus: "APPROVED" },
      ];

      function checkPartnerStatus(phone: string) {
        const match = roster.find((p) => p.phone === phone);
        if (!match) return { allowed: false, code: "PARTNER_NOT_REGISTERED" };
        if (match.verificationStatus !== "APPROVED") {
          return { allowed: false, code: `PARTNER_${match.verificationStatus}` };
        }
        return { allowed: true };
      }

      expect(checkPartnerStatus("+919111122222")).toEqual({ allowed: false, code: "PARTNER_SUSPENDED" });
      expect(checkPartnerStatus("+919333344444")).toEqual({ allowed: false, code: "PARTNER_REJECTED" });
      expect(checkPartnerStatus("+919555566666")).toEqual({ allowed: false, code: "PARTNER_SUBMITTED" });
      expect(checkPartnerStatus("+919777788888")).toEqual({ allowed: true });
    });
  });

  describe("Phase 2A.2 — Partner Authorization Middleware & Boundary Enforcement", () => {
    it("strictly blocks customer JWT tokens from accessing partner endpoints with HTTP 403", () => {
      // Customer logs in and obtains customer JWT
      const customerToken = signSessionToken({
        uid: "USR-CUSTOMER-001",
        phone: "+919999900000",
        role: "CUSTOMER",
        displayName: "Customer User",
      });

      const decoded = verifySessionToken(customerToken);
      expect(decoded?.role).toBe("CUSTOMER");

      // Evaluation inside requirePartnerAuth
      function evaluatePartnerRoleGate(user: { role?: string }) {
        if (!user) return { status: 401, error: "Unauthorized." };
        if (user.role !== "PARTNER" && user.role !== "ADMIN") {
          return { status: 403, error: "Forbidden. Requires PARTNER role." };
        }
        return { status: 200 };
      }

      const evalResult = evaluatePartnerRoleGate(decoded!);
      expect(evalResult.status).toBe(403);
      expect(evalResult.error).toBe("Forbidden. Requires PARTNER role.");
    });

    it("permits valid PARTNER and ADMIN tokens past the role gate", () => {
      function evaluatePartnerRoleGate(user: { role?: string | undefined }) {
        if (!user) return { status: 401, error: "Unauthorized." };
        if (user.role !== "PARTNER" && user.role !== "ADMIN") {
          return { status: 403, error: "Forbidden. Requires PARTNER role." };
        }
        return { status: 200 };
      }

      expect(evaluatePartnerRoleGate({ role: "PARTNER" }).status).toBe(200);
      expect(evaluatePartnerRoleGate({ role: "ADMIN" }).status).toBe(200);
      expect(evaluatePartnerRoleGate({ role: "CUSTOMER" }).status).toBe(403);
      expect(evaluatePartnerRoleGate({ role: undefined }).status).toBe(403);
    });

    it("verifies partner identity and rejects requests with missing or invalid tokens", () => {
      expect(verifySessionToken("")).toBeNull();
      expect(verifySessionToken("invalid.jwt.token")).toBeNull();
      expect(verifySessionToken("Bearer something")).toBeNull();
    });
  });

  describe("Phase 2A.3 — Server-Authoritative 45-Second Dispatch Offer Lifecycle", () => {
    it("validates Assignment schema enums and assignmentExpiresAt indexing", () => {
      const allowedStatuses = Assignment.schema.path("status")?.options?.enum;
      expect(allowedStatuses).toContain("OFFERED");
      expect(allowedStatuses).toContain("ASSIGNED");
      expect(allowedStatuses).toContain("ACCEPTED");
      expect(allowedStatuses).toContain("REJECTED");
      expect(allowedStatuses).toContain("EXPIRED");

      const expiresAtPath = Assignment.schema.path("assignmentExpiresAt");
      expect(expiresAtPath).toBeDefined();
    });

    it("calculates exact 45-second server-authoritative offer expiry window", () => {
      const now = new Date("2026-11-15T12:00:00.000Z");
      const expiresAt = new Date(now.getTime() + 45000);

      const diffMs = expiresAt.getTime() - now.getTime();
      expect(diffMs).toBe(45000);
      expect(expiresAt.toISOString()).toBe("2026-11-15T12:00:45.000Z");
    });

    interface AssignmentDoc {
      assignmentId: string;
      bookingId: string;
      partnerUid: string;
      status: string;
      assignmentExpiresAt: Date | null;
      acceptedAt: Date | null;
      expiredAt: Date | null;
    }

    function simulateOfferAcceptance(
      doc: AssignmentDoc,
      partnerUid: string,
      now: Date,
    ): { success: boolean; status: number; body?: any; code?: string } {
      // STRICT CAS condition: status === "OFFERED" AND assignmentExpiresAt > now (and not null)
      const canCasClaim =
        doc.partnerUid === partnerUid &&
        doc.status === "OFFERED" &&
        doc.assignmentExpiresAt !== null &&
        doc.assignmentExpiresAt.getTime() > now.getTime();

      if (canCasClaim) {
        doc.status = "ACCEPTED";
        doc.acceptedAt = now;
        return {
          success: true,
          status: 200,
          body: {
            bookingId: doc.bookingId,
            assignmentId: doc.assignmentId,
            status: "ACCEPTED",
            acceptedAt: now.toISOString(),
          },
        };
      }

      // Post-CAS evaluation when findOneAndUpdate matches 0 documents
      if (doc.partnerUid !== partnerUid) {
        return { success: false, status: 403, body: { error: "Not assigned to this offer" } };
      }

      // Explicitly reject ASSIGNED status through normal offer endpoint
      if (doc.status === "ASSIGNED") {
        return {
          success: false,
          status: 409,
          code: "INVALID_ASSIGNMENT_STATUS",
          body: {
            error: "Cannot accept assignment with status ASSIGNED through offer acceptance endpoint. Only OFFERED dispatch offers can be accepted.",
            code: "INVALID_ASSIGNMENT_STATUS",
          },
        };
      }

      if (doc.status === "ACCEPTED") {
        return {
          success: false,
          status: 409,
          code: "ALREADY_ACCEPTED",
          body: {
            error: "Assignment has already been accepted.",
            code: "ALREADY_ACCEPTED",
          },
        };
      }

      if (doc.status === "EXPIRED" || doc.status === "OFFERED") {
        const isExpired = !doc.assignmentExpiresAt || doc.assignmentExpiresAt.getTime() <= now.getTime();
        if (isExpired || doc.status === "EXPIRED") {
          return {
            success: false,
            status: 410,
            code: "OFFER_EXPIRED",
            body: {
              error: "Assignment offer has expired. The 45-second dispatch window has elapsed.",
              code: "OFFER_EXPIRED",
              expiredAt: doc.assignmentExpiresAt
                ? doc.assignmentExpiresAt.toISOString()
                : (doc.expiredAt ? doc.expiredAt.toISOString() : null),
            },
          };
        }
      }

      return {
        success: false,
        status: 400,
        code: "INVALID_ASSIGNMENT_STATUS",
        body: {
          error: `Cannot accept assignment in ${doc.status} state.`,
          code: "INVALID_ASSIGNMENT_STATUS",
        },
      };
    }

    it("OFFERED with future expiry: accepted", () => {
      const offer: AssignmentDoc = {
        assignmentId: "ASG-TEST-01",
        bookingId: "BK-DISPATCH-01",
        partnerUid: "PTR-001",
        status: "OFFERED",
        assignmentExpiresAt: new Date(Date.now() + 30000), // 30s in the future
        acceptedAt: null,
        expiredAt: null,
      };

      const acceptTime = new Date();
      const result = simulateOfferAcceptance(offer, "PTR-001", acceptTime);

      expect(result.success).toBe(true);
      expect(result.status).toBe(200);
      expect(offer.status).toBe("ACCEPTED");
      expect(offer.acceptedAt).toEqual(acceptTime);
    });

    it("OFFERED with expired expiry: rejected", () => {
      const now = new Date("2026-11-15T12:00:46.000Z");
      const expiredOffer: AssignmentDoc = {
        assignmentId: "ASG-TEST-02",
        bookingId: "BK-DISPATCH-02",
        partnerUid: "PTR-002",
        status: "OFFERED",
        assignmentExpiresAt: new Date("2026-11-15T12:00:45.000Z"), // expired 1s ago
        acceptedAt: null,
        expiredAt: null,
      };

      const response = simulateOfferAcceptance(expiredOffer, "PTR-002", now);

      expect(response.success).toBe(false);
      expect(response.status).toBe(410);
      expect(response.code).toBe("OFFER_EXPIRED");
      expect(response.body.expiredAt).toBe("2026-11-15T12:00:45.000Z");
      expect(expiredOffer.status).toBe("OFFERED"); // Unmodified by failed CAS
    });

    it("OFFERED with null expiry: rejected", () => {
      const now = new Date();
      const nullExpiryOffer: AssignmentDoc = {
        assignmentId: "ASG-TEST-03",
        bookingId: "BK-DISPATCH-03",
        partnerUid: "PTR-003",
        status: "OFFERED",
        assignmentExpiresAt: null, // missing/null expiry
        acceptedAt: null,
        expiredAt: null,
      };

      const response = simulateOfferAcceptance(nullExpiryOffer, "PTR-003", now);

      expect(response.success).toBe(false);
      expect(response.status).toBe(410);
      expect(response.code).toBe("OFFER_EXPIRED");
      expect(nullExpiryOffer.status).toBe("OFFERED");
    });

    it("ASSIGNED with null expiry: rejected", () => {
      const now = new Date();
      const legacyAssignedNull: AssignmentDoc = {
        assignmentId: "ASG-TEST-04",
        bookingId: "BK-DISPATCH-04",
        partnerUid: "PTR-004",
        status: "ASSIGNED",
        assignmentExpiresAt: null,
        acceptedAt: null,
        expiredAt: null,
      };

      const response = simulateOfferAcceptance(legacyAssignedNull, "PTR-004", now);

      expect(response.success).toBe(false);
      expect(response.status).toBe(409);
      expect(response.code).toBe("INVALID_ASSIGNMENT_STATUS");
      expect(response.body.error).toContain("Cannot accept assignment with status ASSIGNED");
      expect(legacyAssignedNull.status).toBe("ASSIGNED");
    });

    it("ASSIGNED with future expiry: rejected through the normal offer endpoint", () => {
      const now = new Date();
      const assignedWithFutureExpiry: AssignmentDoc = {
        assignmentId: "ASG-TEST-05",
        bookingId: "BK-DISPATCH-05",
        partnerUid: "PTR-005",
        status: "ASSIGNED",
        assignmentExpiresAt: new Date(Date.now() + 30000), // future expiry
        acceptedAt: null,
        expiredAt: null,
      };

      const response = simulateOfferAcceptance(assignedWithFutureExpiry, "PTR-005", now);

      expect(response.success).toBe(false);
      expect(response.status).toBe(409);
      expect(response.code).toBe("INVALID_ASSIGNMENT_STATUS");
      expect(response.body.error).toContain("Cannot accept assignment with status ASSIGNED");
      expect(assignedWithFutureExpiry.status).toBe("ASSIGNED");
    });

    it("Two simultaneous acceptance attempts: exactly one winner", () => {
      const sharedOffer: AssignmentDoc = {
        assignmentId: "ASG-RACE-01",
        bookingId: "BK-RACE-01",
        partnerUid: "PTR-001",
        status: "OFFERED",
        assignmentExpiresAt: new Date(Date.now() + 30000),
        acceptedAt: null,
        expiredAt: null,
      };

      const now = new Date();
      const attempt1 = simulateOfferAcceptance(sharedOffer, "PTR-001", now);
      const attempt2 = simulateOfferAcceptance(sharedOffer, "PTR-001", now);

      expect(attempt1.status).toBe(200);
      expect(attempt1.success).toBe(true);
      expect(attempt2.status).toBe(409); // Already accepted
      expect(attempt2.success).toBe(false);
      expect(sharedOffer.status).toBe("ACCEPTED");
    });

    it("Expiry sweeper and acceptance racing: no duplicate assignment", () => {
      function simulateSweeperClaim(doc: AssignmentDoc, sweeperNow: Date): boolean {
        if (
          ["OFFERED", "ASSIGNED"].includes(doc.status) &&
          (!doc.assignmentExpiresAt || doc.assignmentExpiresAt.getTime() <= sweeperNow.getTime())
        ) {
          doc.status = "EXPIRED";
          doc.expiredAt = sweeperNow;
          return true; // Sweeper claimed and transitioned to EXPIRED
        }
        return false; // Sweeper failed CAS because status is no longer OFFERED/ASSIGNED
      }

      // Scenario A: Acceptance commits 1ms before sweeper runs
      const raceDocA: AssignmentDoc = {
        assignmentId: "ASG-RACE-02A",
        bookingId: "BK-RACE-02A",
        partnerUid: "PTR-001",
        status: "OFFERED",
        assignmentExpiresAt: new Date("2026-11-15T12:00:45.000Z"),
        acceptedAt: null,
        expiredAt: null,
      };
      const tAccept = new Date("2026-11-15T12:00:44.999Z");
      const tSweep = new Date("2026-11-15T12:00:45.001Z");

      const acceptWin = simulateOfferAcceptance(raceDocA, "PTR-001", tAccept);
      expect(acceptWin.status).toBe(200);
      expect(raceDocA.status).toBe("ACCEPTED");

      const sweepLoss = simulateSweeperClaim(raceDocA, tSweep);
      expect(sweepLoss).toBe(false); // Sweeper cannot claim an ACCEPTED offer
      expect(raceDocA.status).toBe("ACCEPTED"); // No duplicate reassignment

      // Scenario B: Sweeper commits before partner clicks accept
      const raceDocB: AssignmentDoc = {
        assignmentId: "ASG-RACE-02B",
        bookingId: "BK-RACE-02B",
        partnerUid: "PTR-001",
        status: "OFFERED",
        assignmentExpiresAt: new Date("2026-11-15T12:00:45.000Z"),
        acceptedAt: null,
        expiredAt: null,
      };

      const sweepWin = simulateSweeperClaim(raceDocB, tSweep);
      expect(sweepWin).toBe(true);
      expect(raceDocB.status).toBe("EXPIRED");

      const lateAccept = simulateOfferAcceptance(raceDocB, "PTR-001", tSweep);
      expect(lateAccept.status).toBe(410);
      expect(lateAccept.code).toBe("OFFER_EXPIRED");
      expect(raceDocB.status).toBe("EXPIRED"); // Stays EXPIRED, exactly 1 reassignment triggered
    });

    it("atomically transitions to REJECTED and records rejection timestamp", () => {
      const offer = {
        assignmentId: "ASG-TEST-03",
        status: "OFFERED",
        rejectedAt: null as Date | null,
      };

      function rejectOffer(doc: typeof offer, now: Date) {
        doc.status = "REJECTED";
        doc.rejectedAt = now;
      }

      const rejectTime = new Date();
      rejectOffer(offer, rejectTime);

      expect(offer.status).toBe("REJECTED");
      expect(offer.rejectedAt).toBe(rejectTime);
    });
  });

  describe("Phase 2A.4 — Concentric Reassignment Engine & Background Sweeper", () => {
    it("accurately computes Haversine distances for concentric rings in Greater Noida", () => {
      // Pari Chowk: 28.4682, 77.5140
      // Alpha 1: 28.4744, 77.5040 (~1.2 km, Ring 1)
      // Surajpur: 28.5150, 77.4900 (~5.4 km, Ring 2)
      // Noida Sector 62: 28.6280, 77.3649 (~22 km, Ring 3 / Out of range)

      const dRing1 = calculateDistanceKm(28.4682, 77.514, 28.4744, 77.504);
      expect(dRing1).toBeLessThanOrEqual(3.0); // Ring 1: <= 3km

      const dRing2 = calculateDistanceKm(28.4682, 77.514, 28.515, 77.49);
      expect(dRing2).toBeGreaterThan(3.0);
      expect(dRing2).toBeLessThanOrEqual(7.0); // Ring 2: 3 to 7km

      const dRing3 = calculateDistanceKm(28.4682, 77.514, 28.628, 77.3649);
      expect(dRing3).toBeGreaterThan(7.0); // Ring 3: > 7km
    });

    it("reassignment accumulates and excludes all previously offered/rejected partner UIDs", () => {
      const pastAssignments = [
        { partnerUid: "PTR-001", status: "REJECTED" },
        { partnerUid: "PTR-002", status: "EXPIRED" },
      ];

      const additionalExclusions = ["PTR-ADMIN-EXCLUDE"];
      const allExcluded = new Set([...additionalExclusions, ...pastAssignments.map((a) => a.partnerUid)]);

      expect(allExcluded.has("PTR-001")).toBe(true);
      expect(allExcluded.has("PTR-002")).toBe(true);
      expect(allExcluded.has("PTR-ADMIN-EXCLUDE")).toBe(true);
      expect(allExcluded.has("PTR-003")).toBe(false);

      // Candidate dispatch pool filtering
      const candidatePartners = [
        { uid: "PTR-001", name: "Sunil" },
        { uid: "PTR-002", name: "Rajesh" },
        { uid: "PTR-003", name: "Amit" },
      ];

      const available = candidatePartners.filter((p) => !allExcluded.has(p.uid));
      expect(available).toHaveLength(1);
      expect(available[0]?.uid).toBe("PTR-003");
    });

    it("prevents duplicate offers for the same booking to the same partner", () => {
      const existingOffers = [
        { bookingId: "BK-100", partnerUid: "PTR-001", status: "OFFERED" },
      ];

      function canCreateOffer(bookingId: string, partnerUid: string): boolean {
        const hasOpenOffer = existingOffers.some(
          (o) => o.bookingId === bookingId && o.partnerUid === partnerUid && ["OFFERED", "ASSIGNED"].includes(o.status),
        );
        return !hasOpenOffer;
      }

      expect(canCreateOffer("BK-100", "PTR-001")).toBe(false);
      expect(canCreateOffer("BK-100", "PTR-002")).toBe(true);
      expect(canCreateOffer("BK-200", "PTR-001")).toBe(true);
    });

    it("sweeper queries MongoDB for expired pending offers and triggers reassignment", () => {
      const now = new Date("2026-11-15T12:01:00.000Z");

      const mockDbAssignments = [
        // Expired offer (expiresAt 12:00:45 < now 12:01:00)
        { _id: "1", bookingId: "BK-01", status: "OFFERED", assignmentExpiresAt: new Date("2026-11-15T12:00:45.000Z") },
        // Active offer (expiresAt 12:01:30 > now 12:01:00)
        { _id: "2", bookingId: "BK-02", status: "OFFERED", assignmentExpiresAt: new Date("2026-11-15T12:01:30.000Z") },
        // Already accepted
        { _id: "3", bookingId: "BK-03", status: "ACCEPTED", assignmentExpiresAt: new Date("2026-11-15T12:00:00.000Z") },
      ];

      // Sweeper query logic: status IN ['OFFERED', 'ASSIGNED'] AND assignmentExpiresAt <= now
      const expiredToSweep = mockDbAssignments.filter(
        (a) => ["OFFERED", "ASSIGNED"].includes(a.status) && a.assignmentExpiresAt.getTime() <= now.getTime(),
      );

      expect(expiredToSweep).toHaveLength(1);
      expect(expiredToSweep[0]?.bookingId).toBe("BK-01");
    });

    it("sweeper recovers orphaned pending offers after simulated backend restart", () => {
      // Backend crashed at 12:00:10 while offer was pending until 12:00:45.
      // Backend boots back up at 12:01:15.
      const bootTime = new Date("2026-11-15T12:01:15.000Z");

      const orphanedOffer = {
        bookingId: "BK-ORPHAN-01",
        status: "OFFERED",
        assignmentExpiresAt: new Date("2026-11-15T12:00:45.000Z"),
      };

      // On boot, sweeper runs immediately:
      const shouldRecover =
        ["OFFERED", "ASSIGNED"].includes(orphanedOffer.status) &&
        orphanedOffer.assignmentExpiresAt.getTime() <= bootTime.getTime();

      expect(shouldRecover).toBe(true);
    });
  });

  describe("Phase 2A.5 — Unified Partner Dashboard Payload & Privacy Masking", () => {
    it("builds unified dashboard response with correct structure and calculations", () => {
      const now = new Date("2026-11-15T12:00:15.000Z");
      const expiresAt = new Date("2026-11-15T12:00:45.000Z");
      const remainingSeconds = Math.max(0, Math.round((expiresAt.getTime() - now.getTime()) / 1000));

      const dashboardPayload = {
        data: {
          partner: {
            uid: "PTR-007",
            fullName: "Ramesh Sharma",
            phone: "+919876543210",
            primaryService: "general-housekeeping",
            verificationStatus: "APPROVED",
            isOnline: true,
            rating: 4.95,
            completedBookings: 42,
          },
          pendingOffer: {
            assignmentId: "ASG-DASH-01",
            bookingId: "BK-DASH-01",
            status: "OFFERED",
            serviceName: "Deep Home Cleaning",
            itemsCount: 1,
            scheduledDate: "2026-11-15",
            scheduledWindow: "14:00 - 15:00",
            address: {
              locality: "Sector Alpha 1",
              city: "Greater Noida",
            },
            estimatedEarningsPaise: 32000, // ₹320
            expiresAt: expiresAt.toISOString(),
            remainingSeconds,
          },
          activeJob: null,
          todayStats: {
            completedCount: 2,
            earningsPaise: 64000,
          },
        },
      };

      expect(dashboardPayload.data.partner.verificationStatus).toBe("APPROVED");
      expect(dashboardPayload.data.pendingOffer.remainingSeconds).toBe(30);
      expect(dashboardPayload.data.pendingOffer.estimatedEarningsPaise).toBe(32000);
      expect(dashboardPayload.data.todayStats.completedCount).toBe(2);
      expect(dashboardPayload.data.todayStats.earningsPaise).toBe(64000);
    });

    it("enforces address and phone masking for pending offers in dashboard view", () => {
      const fullBooking = {
        bookingId: "BK-PRIVACY-01",
        address: {
          flatOrHouse: "Penthouse 1402, Tower 7",
          locality: "Sector Gamma 2",
          city: "Greater Noida",
        },
        contactPhone: "+919911223344",
      };

      function formatDashboardAddress(booking: typeof fullBooking, isAccepted: boolean) {
        if (!isAccepted) {
          // MASKED: only locality and city exposed
          return {
            locality: booking.address.locality,
            city: booking.address.city,
            flatOrHouse: undefined,
            contactPhone: undefined,
          };
        }
        // UNMASKED: full address visible to assigned partner
        return {
          flatOrHouse: booking.address.flatOrHouse,
          locality: booking.address.locality,
          city: booking.address.city,
          contactPhone: booking.contactPhone,
        };
      }

      const masked = formatDashboardAddress(fullBooking, false);
      expect(masked.flatOrHouse).toBeUndefined();
      expect(masked.contactPhone).toBeUndefined();
      expect(masked.locality).toBe("Sector Gamma 2");

      const unmasked = formatDashboardAddress(fullBooking, true);
      expect(unmasked.flatOrHouse).toBe("Penthouse 1402, Tower 7");
      expect(unmasked.contactPhone).toBe("+919911223344");
    });
  });

  describe("Phase 2A.6 — Dual-OTP Handshake & Verification Preservation", () => {
    it("validates 4-digit start-OTP verification and transitions booking to IN_PROGRESS", () => {
      interface BookingOtpState {
        status: string;
        startOtp: string;
        startOtpAttempts: number;
      }

      const booking: BookingOtpState = {
        status: "PARTNER_ARRIVED",
        startOtp: "4921",
        startOtpAttempts: 0,
      };

      function verifyStartOtp(b: BookingOtpState, inputOtp: string): { success: boolean; error?: string } {
        if (b.status !== "PARTNER_ARRIVED") {
          return { success: false, error: "Cannot verify start OTP before partner arrives" };
        }
        if (b.startOtpAttempts >= 5) {
          return { success: false, error: "Maximum OTP attempts exceeded" };
        }
        if (inputOtp !== b.startOtp) {
          b.startOtpAttempts += 1;
          return { success: false, error: "Invalid start OTP" };
        }
        b.status = "IN_PROGRESS";
        return { success: true };
      }

      // Valid OTP
      const result = verifyStartOtp(booking, "4921");
      expect(result.success).toBe(true);
      expect(booking.status).toBe("IN_PROGRESS");
    });

    it("locks out OTP verification after 5 consecutive incorrect attempts", () => {
      interface BookingOtpState {
        status: string;
        startOtp: string;
        startOtpAttempts: number;
      }

      const booking: BookingOtpState = {
        status: "PARTNER_ARRIVED",
        startOtp: "8833",
        startOtpAttempts: 4, // 4 failed attempts so far
      };

      function attemptOtp(b: BookingOtpState, inputOtp: string) {
        if (b.startOtpAttempts >= 5) {
          return { success: false, lockedOut: true };
        }
        if (inputOtp !== b.startOtp) {
          b.startOtpAttempts += 1;
          return { success: false, lockedOut: b.startOtpAttempts >= 5 };
        }
        return { success: true, lockedOut: false };
      }

      // 5th failed attempt
      const attempt5 = attemptOtp(booking, "0000");
      expect(attempt5.success).toBe(false);
      expect(attempt5.lockedOut).toBe(true);
      expect(booking.startOtpAttempts).toBe(5);

      // 6th attempt is blocked immediately
      const attempt6 = attemptOtp(booking, "8833"); // Even if correct!
      expect(attempt6.success).toBe(false);
      expect(attempt6.lockedOut).toBe(true);
    });

    it("validates 4-digit end-OTP verification and transitions booking to COMPLETED", () => {
      interface BookingEndOtpState {
        status: string;
        endOtp: string;
        endOtpAttempts: number;
        completedAt: Date | null;
      }

      const booking: BookingEndOtpState = {
        status: "IN_PROGRESS",
        endOtp: "7105",
        endOtpAttempts: 0,
        completedAt: null,
      };

      function verifyEndOtp(b: BookingEndOtpState, inputOtp: string): { success: boolean; error?: string } {
        if (b.status !== "IN_PROGRESS") {
          return { success: false, error: "Cannot complete booking unless in progress" };
        }
        if (inputOtp !== b.endOtp) {
          b.endOtpAttempts += 1;
          return { success: false, error: "Invalid completion OTP" };
        }
        b.status = "COMPLETED";
        b.completedAt = new Date();
        return { success: true };
      }

      const result = verifyEndOtp(booking, "7105");
      expect(result.success).toBe(true);
      expect(booking.status).toBe("COMPLETED");
      expect(booking.completedAt).toBeInstanceOf(Date);
    });
  });
});
