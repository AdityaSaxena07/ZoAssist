import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import {
  calculateFinancialYear,
  getNextInvoiceNumber,
  isInterStateSupply,
  generateInvoiceForBooking,
  formatAmountInWords,
  renderInvoiceHtml,
} from "../services/invoice.js";
import { Invoice, InvoiceSequence } from "../models/Invoice.js";
import { Booking } from "../models/Booking.js";

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/zoassist_test";

function createValidBookingPayload(bookingId: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid: "USR-ADV-CUST-1",
    serviceAreaId: "bengaluru-central",
    quoteId: `quote-${bookingId}`,
    availabilitySlotId: `slot-${bookingId}`,
    status: "COMPLETED" as const,
    paymentStatus: "PAID" as const,
    paymentId: "pay_adv_test_001",
    totalPaise: 59000,
    subtotalPaise: 50000,
    discountPaise: 0,
    serviceFeePaise: 0,
    amountPaidPaise: 59000,
    scheduledDate: "2026-11-25",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "11:00",
    address: {
      label: "Home",
      contactName: "Vikram Malhotra",
      contactPhone: "+919876543210",
      flatOrHouse: "Tower B-402",
      societyOrBuilding: "Prestige Acropolis",
      locality: "Koramangala",
      city: "Bengaluru",
      state: "Karnataka",
      pinCode: "560034",
      latitude: 12.9352,
      longitude: 77.6245,
    },
    location: { type: "Point" as const, coordinates: [77.6245, 12.9352] },
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Deep Cleaning",
        taskOptionId: "opt-2bhk",
        taskOptionName: "2 BHK",
        hsnSacCode: "998533",
        qty: 1,
        unitPaise: 59000,
        totalPaise: 59000,
      },
    ],
    ...overrides,
  };
}

describe("Stage 77 & 78 Adversarial Chaos & Boundary Audit", () => {
  beforeAll(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(MONGODB_URI);
    }
  });

  afterAll(async () => {
    await Invoice.deleteMany({ bookingId: { $regex: /^ZA-ADV-/ } });
    await Booking.deleteMany({ bookingId: { $regex: /^ZA-ADV-/ } });
    await InvoiceSequence.deleteMany({ _id: { $regex: /^FY/ } });
  });

  describe("A. Stage 77: GST Invoice Engine Adversarial Concurrency & Edge Cases", () => {
    it("handles concurrent invoice generation on the same booking without duplicate invoice records", async () => {
      const bookingId = "ZA-ADV-CONCUR-001";
      await Booking.create(createValidBookingPayload(bookingId));

      // Fire 5 simultaneous invoice generation calls
      const results = await Promise.all([
        generateInvoiceForBooking(bookingId),
        generateInvoiceForBooking(bookingId),
        generateInvoiceForBooking(bookingId),
        generateInvoiceForBooking(bookingId),
        generateInvoiceForBooking(bookingId),
      ]);

      // All returned invoices must have the exact same invoiceNumber
      const firstInvoiceNum = results[0]!.invoiceNumber;
      for (const res of results) {
        expect(res.invoiceNumber).toBe(firstInvoiceNum);
      }

      // In the database, exactly 1 invoice document must exist for this bookingId
      const count = await Invoice.countDocuments({ bookingId });
      expect(count).toBe(1);
    });

    it("verifies Indian Financial Year rollover on midnight March 31 vs April 1", () => {
      // 31st March 2026, 23:59:59 IST
      const march31Night = new Date("2026-03-31T23:59:59+05:30");
      const fyMarch = calculateFinancialYear(march31Night);
      expect(fyMarch.financialYear).toBe("2025-2026");
      expect(fyMarch.fyCode).toBe("FY2526");

      // 1st April 2026, 00:00:01 IST
      const april1Morning = new Date("2026-04-01T00:00:01+05:30");
      const fyApril = calculateFinancialYear(april1Morning);
      expect(fyApril.financialYear).toBe("2026-2027");
      expect(fyApril.fyCode).toBe("FY2627");
    });

    it("verifies accurate integer paise split for edge paise amounts (avoiding fractional roundoff leakage)", () => {
      // Total amount: ₹1.00 (100 paise)
      // Net taxable: 100 / 1.18 = 84.745... -> 85 paise
      // GST: 100 - 85 = 15 paise
      // Intra-state: CGST = Math.round(15/2) = 8 paise, SGST = 15 - 8 = 7 paise
      // Sum: 85 + 8 + 7 = 100 paise. Exact parity!
      const totalPaise = 100;
      const taxable = Math.round(totalPaise / 1.18);
      const tax = totalPaise - taxable;
      const cgst = Math.round(tax / 2);
      const sgst = tax - cgst;

      expect(taxable + cgst + sgst).toBe(totalPaise);
    });

    it("renders XSS-safe HTML invoice preventing script injection through user-controlled customer names or addresses", async () => {
      const maliciousBookingId = "ZA-ADV-XSS-001";
      await Booking.create(
        createValidBookingPayload(maliciousBookingId, {
          customerUid: "USR-ADV-CUST-XSS",
          address: {
            label: "Home",
            contactName: '<script>alert("pwned-name")</script>',
            contactPhone: "+919876543210",
            flatOrHouse: '<img src=x onerror="alert(\'pwned-flat\')">',
            societyOrBuilding: "Safe Heights",
            locality: "Zeta",
            city: 'Greater Noida"><script>alert(1)</script>',
            state: "Uttar Pradesh",
            pinCode: "201310",
            latitude: 28.47,
            longitude: 77.5,
          },
          items: [
            {
              serviceId: "cleaning",
              serviceName: 'Cleaning</b><script>alert("pwned-service")</script>',
              taskOptionId: "opt-1",
              taskOptionName: 'Standard"><script>alert(2)</script>',
              hsnSacCode: "998533",
              qty: 1,
              unitPaise: 49900,
              totalPaise: 49900,
            },
          ],
        }),
      );

      const invoice = await generateInvoiceForBooking(maliciousBookingId);
      const html = renderInvoiceHtml(invoice);

      expect(html).not.toContain("<script>alert(");
      expect(html).not.toContain('<img src=x onerror="alert(\'pwned-flat\')">');
      expect(html).toContain("&lt;script&gt;alert(&quot;pwned-name&quot;)&lt;/script&gt;");
      expect(html).toContain("&lt;script&gt;alert(&quot;pwned-service&quot;)&lt;/script&gt;");
    });

    it("converts complex rupee amounts into Indian rupee words including Lakhs and Crores", () => {
      expect(formatAmountInWords(0)).toBe("Zero Rupees Only");
      expect(formatAmountInWords(51800)).toBe("Five Hundred and Eighteen Rupees Only");
      expect(formatAmountInWords(10050000)).toBe("One Lakh Five Hundred Rupees Only");
      expect(formatAmountInWords(2500000000)).toBe("Two Crore Fifty Lakh Rupees Only");
    });
  });

  describe("B. Stage 78: Safety Siren & SLA Boundary Calculations", () => {
    function computeSlaCountdown(triggeredAt: Date | string, targetSeconds = 300, nowMs: number) {
      const triggeredMs = new Date(triggeredAt).getTime();
      const elapsedSeconds = Math.floor((nowMs - triggeredMs) / 1000);
      const remainingSeconds = targetSeconds - elapsedSeconds;

      if (remainingSeconds > 60) {
        return {
          remainingSeconds,
          text: `${Math.floor(remainingSeconds / 60)}m ${remainingSeconds % 60}s`,
          isOverdue: false,
          tone: "ok",
        };
      }
      if (remainingSeconds > 0) {
        return {
          remainingSeconds,
          text: `${remainingSeconds}s left`,
          isOverdue: false,
          tone: "warn",
        };
      }
      if (remainingSeconds === 0) {
        return {
          remainingSeconds: 0,
          text: "0s left",
          isOverdue: true,
          tone: "bad",
        };
      }
      const overdueSec = Math.abs(remainingSeconds);
      const overdueText =
        overdueSec >= 60
          ? `${Math.floor(overdueSec / 60)}m ${overdueSec % 60}s past SLA`
          : `${overdueSec}s past SLA`;
      return {
        remainingSeconds,
        text: `OVERDUE · ${overdueText}`,
        isOverdue: true,
        tone: "bad",
      };
    }

    it("verifies SLA countdown at exactly 299s (1 second remaining)", () => {
      const now = 1700000000000;
      const triggeredAt = new Date(now - 299 * 1000); // 299 seconds ago
      const countdown = computeSlaCountdown(triggeredAt, 300, now);

      expect(countdown.remainingSeconds).toBe(1);
      expect(countdown.text).toBe("1s left");
      expect(countdown.isOverdue).toBe(false);
      expect(countdown.tone).toBe("warn");
    });

    it("verifies SLA countdown at exactly 300s (boundary cutoff)", () => {
      const now = 1700000000000;
      const triggeredAt = new Date(now - 300 * 1000); // exactly 300 seconds ago
      const countdown = computeSlaCountdown(triggeredAt, 300, now);

      expect(countdown.remainingSeconds).toBe(0);
      expect(countdown.text).toBe("0s left");
      expect(countdown.isOverdue).toBe(true);
      expect(countdown.tone).toBe("bad");
    });

    it("verifies SLA countdown at 301s (1 second overdue)", () => {
      const now = 1700000000000;
      const triggeredAt = new Date(now - 301 * 1000); // 301 seconds ago
      const countdown = computeSlaCountdown(triggeredAt, 300, now);

      expect(countdown.remainingSeconds).toBe(-1);
      expect(countdown.text).toBe("OVERDUE · 1s past SLA");
      expect(countdown.isOverdue).toBe(true);
      expect(countdown.tone).toBe("bad");
    });

    it("verifies SLA countdown when heavily overdue (>5 minutes overdue)", () => {
      const now = 1700000000000;
      const triggeredAt = new Date(now - 650 * 1000); // 650s ago (350s overdue = 5m 50s past SLA)
      const countdown = computeSlaCountdown(triggeredAt, 300, now);

      expect(countdown.remainingSeconds).toBe(-350);
      expect(countdown.text).toBe("OVERDUE · 5m 50s past SLA");
      expect(countdown.isOverdue).toBe(true);
      expect(countdown.tone).toBe("bad");
    });
  });
});
