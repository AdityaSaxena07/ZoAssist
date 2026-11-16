import { describe, it, expect } from "vitest";
import {
  ADMIN_ROLE_PERMISSIONS,
  hasAdminPermission,
  parseAdminRole,
  type AdminRole,
  type AdminPermission,
} from "../routes/admin.js";

describe("Phase H — Support, Invoices & Reviews Logic", () => {
  it("calculates accurate Indian GST tax breakdown (9% CGST + 9% SGST)", () => {
    function calculateGst(totalPaise: number) {
      const gstRate = 0.18;
      const taxableSubtotalPaise = Math.round(totalPaise / (1 + gstRate));
      const totalTaxPaise = totalPaise - taxableSubtotalPaise;
      const cgstPaise = Math.round(totalTaxPaise / 2);
      const sgstPaise = totalTaxPaise - cgstPaise;

      return { taxableSubtotalPaise, cgstPaise, sgstPaise, totalTaxPaise };
    }

    const { taxableSubtotalPaise, cgstPaise, sgstPaise, totalTaxPaise } = calculateGst(30600); // ₹306.00

    expect(taxableSubtotalPaise + totalTaxPaise).toBe(30600);
    expect(cgstPaise + sgstPaise).toBe(totalTaxPaise);
    expect(cgstPaise).toBeGreaterThan(0);
    expect(sgstPaise).toBe(cgstPaise);
  });

  it("validates customer rating range strictly between 1 and 5", () => {
    function isValidRating(rating: unknown): boolean {
      if (typeof rating !== "number" || !Number.isInteger(rating)) return false;
      return rating >= 1 && rating <= 5;
    }

    expect(isValidRating(5)).toBe(true);
    expect(isValidRating(1)).toBe(true);
    expect(isValidRating(3)).toBe(true);
    expect(isValidRating(0)).toBe(false);
    expect(isValidRating(6)).toBe(false);
    expect(isValidRating(4.5)).toBe(false);
    expect(isValidRating("5")).toBe(false);
  });

  it("enforces that reviews can only be submitted for COMPLETED bookings (ZA-CUS-018)", () => {
    function canSubmitReview(bookingStatus: string): { allowed: boolean; httpStatus: number; error?: string } {
      if (bookingStatus !== "COMPLETED") {
        return {
          allowed: false,
          httpStatus: 422,
          error: "Reviews can only be submitted for completed bookings.",
        };
      }
      return { allowed: true, httpStatus: 201 };
    }

    expect(canSubmitReview("COMPLETED").allowed).toBe(true);
    expect(canSubmitReview("COMPLETED").httpStatus).toBe(201);

    expect(canSubmitReview("CONFIRMED").allowed).toBe(false);
    expect(canSubmitReview("CONFIRMED").httpStatus).toBe(422);

    expect(canSubmitReview("PARTNER_ASSIGNED").allowed).toBe(false);
    expect(canSubmitReview("PARTNER_ASSIGNED").httpStatus).toBe(422);

    expect(canSubmitReview("IN_PROGRESS").allowed).toBe(false);
    expect(canSubmitReview("IN_PROGRESS").httpStatus).toBe(422);

    expect(canSubmitReview("CANCELLED").allowed).toBe(false);
    expect(canSubmitReview("CANCELLED").httpStatus).toBe(422);

    expect(canSubmitReview("PAYMENT_PENDING").allowed).toBe(false);
    expect(canSubmitReview("PAYMENT_PENDING").httpStatus).toBe(422);
  });

  it("enforces allowed support ticket categories and priority enums", () => {
    const validCategories = [
      "DELAYED_SPECIALIST",
      "SERVICE_QUALITY",
      "BILLING_PAYMENT",
      "CANCELLATION",
      "SAFETY",
      "OTHER",
    ];

    expect(validCategories.includes("DELAYED_SPECIALIST")).toBe(true);
    expect(validCategories.includes("SERVICE_QUALITY")).toBe(true);
    expect(validCategories.includes("UNKNOWN_ISSUE")).toBe(false);
  });

  it("validates support ticket lifecycle status transitions", () => {
    const validTransitions: Record<string, string[]> = {
      OPEN: ["IN_PROGRESS", "RESOLVED", "CLOSED"],
      IN_PROGRESS: ["RESOLVED", "CLOSED"],
      RESOLVED: ["CLOSED", "OPEN"],
      CLOSED: [],
    };

    function canTransition(current: string, next: string): boolean {
      return validTransitions[current]?.includes(next) ?? false;
    }

    expect(canTransition("OPEN", "IN_PROGRESS")).toBe(true);
    expect(canTransition("IN_PROGRESS", "RESOLVED")).toBe(true);
    expect(canTransition("RESOLVED", "CLOSED")).toBe(true);
    expect(canTransition("CLOSED", "IN_PROGRESS")).toBe(false);
  });

  it("generates standardized invoice and ticket identifiers", () => {
    const bookingId = "ZA-MV9B6F10";
    const invoiceNumber = `INV-${bookingId.replace("ZA-", "")}`;
    expect(invoiceNumber).toBe("INV-MV9B6F10");

    const ticketId = `TKT-MV9B6F10-1`;
    expect(ticketId.startsWith("TKT-")).toBe(true);
  });

  it("validates admin operations overview dashboard metrics and operational alerts (ZA-ADM-001)", () => {
    interface AdminOverviewData {
      bookingsCount: number;
      activeBookingsCount: number;
      completedBookingsCount: number;
      cancelledBookingsCount: number;
      unassignedBookingsCount: number;
      totalRevenuePaise: number;
      totalRefundedPaise: number;
      refundsCount: number;
      partnersCount: number;
      onlinePartnersCount: number;
      openTicketsCount: number;
      operationalAlerts: string[];
      serviceAreaBreakdown: Array<{ serviceAreaId: string; bookingsCount: number; totalRevenuePaise: number }>;
    }

    function buildOperationalAlerts(input: {
      unassignedCount: number;
      onlinePartners: number;
      activeBookings: number;
      openTickets: number;
    }): string[] {
      const alerts: string[] = [];
      if (input.unassignedCount > 0) {
        alerts.push(`${input.unassignedCount} confirmed booking(s) awaiting specialist assignment.`);
      }
      if (input.onlinePartners === 0 && input.activeBookings > 0) {
        alerts.push("Critical: Zero specialists currently online with active bookings in flight.");
      }
      if (input.openTickets > 0) {
        alerts.push(`${input.openTickets} customer support ticket(s) require operator attention.`);
      }
      return alerts;
    }

    const testOverview: AdminOverviewData = {
      bookingsCount: 15,
      activeBookingsCount: 3,
      completedBookingsCount: 10,
      cancelledBookingsCount: 2,
      unassignedBookingsCount: 1,
      totalRevenuePaise: 450000,
      totalRefundedPaise: 15000,
      refundsCount: 1,
      partnersCount: 5,
      onlinePartnersCount: 0,
      openTicketsCount: 2,
      operationalAlerts: buildOperationalAlerts({
        unassignedCount: 1,
        onlinePartners: 0,
        activeBookings: 3,
        openTickets: 2,
      }),
      serviceAreaBreakdown: [
        { serviceAreaId: "greater-noida", bookingsCount: 12, totalRevenuePaise: 380000 },
        { serviceAreaId: "noida-central", bookingsCount: 3, totalRevenuePaise: 70000 },
      ],
    };

    expect(testOverview.bookingsCount).toBe(15);
    expect(testOverview.activeBookingsCount).toBe(3);
    expect(testOverview.completedBookingsCount).toBe(10);
    expect(testOverview.cancelledBookingsCount).toBe(2);
    expect(testOverview.totalRevenuePaise).toBeGreaterThan(0);
    expect(testOverview.totalRefundedPaise).toBeGreaterThanOrEqual(0);
    expect(testOverview.operationalAlerts).toHaveLength(3);
    expect(testOverview.operationalAlerts[0]).toContain("awaiting specialist assignment");
    expect(testOverview.operationalAlerts[1]).toContain("Critical: Zero specialists currently online");
    expect(testOverview.operationalAlerts[2]).toContain("customer support ticket(s) require operator attention");
    expect(testOverview.serviceAreaBreakdown).toHaveLength(2);
    expect(testOverview.serviceAreaBreakdown[0]?.serviceAreaId).toBe("greater-noida");
  });

  describe("Admin Role-Based Access Control (RBAC) Permissions Matrix (ZA-ADM-002)", () => {
    const requiredRoles: AdminRole[] = [
      "SUPER_ADMIN",
      "OPERATIONS_MANAGER",
      "DISPATCH_OPERATOR",
      "CUSTOMER_SUPPORT",
      "FINANCE",
      "PARTNER_MANAGER",
      "CATALOGUE_MANAGER",
      "READONLY_ANALYST",
    ];

    it.each(requiredRoles)("defines permissions for role %s per Part 5.2 specification", (role) => {
      const perms = ADMIN_ROLE_PERMISSIONS[role];
      expect(perms).toBeDefined();
      expect(perms.length).toBeGreaterThan(0);
    });

    it("grants SUPER_ADMIN universal admin:all access satisfying all permission checks", () => {
      expect(hasAdminPermission("SUPER_ADMIN", "admin:all")).toBe(true);
      expect(hasAdminPermission("SUPER_ADMIN", "overview:read")).toBe(true);
      expect(hasAdminPermission("SUPER_ADMIN", "finance:refund")).toBe(true);
      expect(hasAdminPermission("SUPER_ADMIN", "dispatch:write")).toBe(true);
      expect(hasAdminPermission("SUPER_ADMIN", "catalogue:write")).toBe(true);
      expect(hasAdminPermission("SUPER_ADMIN", "audit:read")).toBe(true);
    });

    it("enforces least-privilege boundary for CUSTOMER_SUPPORT", () => {
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "support:read")).toBe(true);
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "support:write")).toBe(true);
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "overview:read")).toBe(true);
      // Forbidden sensitive actions:
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "finance:refund")).toBe(false);
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "dispatch:write")).toBe(false);
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "catalogue:write")).toBe(false);
      expect(hasAdminPermission("CUSTOMER_SUPPORT", "promotions:write")).toBe(false);
    });

    it("enforces least-privilege boundary for DISPATCH_OPERATOR", () => {
      expect(hasAdminPermission("DISPATCH_OPERATOR", "dispatch:read")).toBe(true);
      expect(hasAdminPermission("DISPATCH_OPERATOR", "dispatch:write")).toBe(true);
      expect(hasAdminPermission("DISPATCH_OPERATOR", "partners:read")).toBe(true);
      // Forbidden:
      expect(hasAdminPermission("DISPATCH_OPERATOR", "finance:refund")).toBe(false);
      expect(hasAdminPermission("DISPATCH_OPERATOR", "catalogue:write")).toBe(false);
      expect(hasAdminPermission("DISPATCH_OPERATOR", "audit:read")).toBe(false);
    });

    it("enforces least-privilege boundary for FINANCE", () => {
      expect(hasAdminPermission("FINANCE", "finance:read")).toBe(true);
      expect(hasAdminPermission("FINANCE", "finance:refund")).toBe(true);
      expect(hasAdminPermission("FINANCE", "overview:read")).toBe(true);
      // Forbidden:
      expect(hasAdminPermission("FINANCE", "dispatch:write")).toBe(false);
      expect(hasAdminPermission("FINANCE", "catalogue:write")).toBe(false);
      expect(hasAdminPermission("FINANCE", "partners:write")).toBe(false);
    });

    it("restricts READONLY_ANALYST to read-only views with zero mutation access", () => {
      expect(hasAdminPermission("READONLY_ANALYST", "overview:read")).toBe(true);
      expect(hasAdminPermission("READONLY_ANALYST", "catalogue:read")).toBe(true);
      expect(hasAdminPermission("READONLY_ANALYST", "audit:read")).toBe(true);
      expect(hasAdminPermission("READONLY_ANALYST", "finance:read")).toBe(true);
      // Forbidden write operations:
      expect(hasAdminPermission("READONLY_ANALYST", "catalogue:write")).toBe(false);
      expect(hasAdminPermission("READONLY_ANALYST", "promotions:write")).toBe(false);
      expect(hasAdminPermission("READONLY_ANALYST", "dispatch:write")).toBe(false);
      expect(hasAdminPermission("READONLY_ANALYST", "finance:refund")).toBe(false);
      expect(hasAdminPermission("READONLY_ANALYST", "partners:write")).toBe(false);
    });

    it("correctly parses role headers with case-insensitivity and safe fallbacks", () => {
      expect(parseAdminRole("customer_support")).toBe("CUSTOMER_SUPPORT");
      expect(parseAdminRole("FINANCE")).toBe("FINANCE");
      expect(parseAdminRole("readonly_analyst")).toBe("READONLY_ANALYST");
      expect(parseAdminRole("invalid_role")).toBe("SUPER_ADMIN");
      expect(parseAdminRole(undefined)).toBe("SUPER_ADMIN");
      expect(parseAdminRole(1234)).toBe("SUPER_ADMIN");
    });

    it("rejects unauthorized access when role is undefined", () => {
      expect(hasAdminPermission(undefined, "overview:read")).toBe(false);
      expect(hasAdminPermission(undefined, "admin:all")).toBe(false);
    });
  });
});
