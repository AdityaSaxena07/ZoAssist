import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Invoice, InvoiceSequence } from "../models/Invoice.js";
import { Payment } from "../models/Payment.js";
import {
  calculateFinancialYear,
  getNextInvoiceNumber,
  isInterStateSupply,
  generateInvoiceForBooking,
  formatAmountInWords,
  renderInvoiceHtml,
} from "../services/invoice.js";
import { signSessionToken } from "../lib/jwt-session.js";

const ADMIN_KEY = "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
process.env["ADMIN_API_KEY"] = ADMIN_KEY;

const app = createApp();

describe("Authoritative GST Tax Invoice Engine & Lifecycle (TSK-INVOICE-LIFECYCLE-001)", () => {
  const customerUid1 = "cust-invoice-test-01";
  const customerUid2 = "cust-invoice-test-02";
  let token1: string;
  let token2: string;

  beforeAll(async () => {
    await connectMongo();
    token1 = signSessionToken({ uid: customerUid1, phone: "+919876543210", role: "CUSTOMER" } as any);
    token2 = signSessionToken({ uid: customerUid2, phone: "+919876543211", role: "CUSTOMER" } as any);
  });

  afterAll(async () => {
    // Clean up test invoices and bookings
    await Invoice.deleteMany({ customerUid: { $in: [customerUid1, customerUid2] } });
    await Booking.deleteMany({ customerUid: { $in: [customerUid1, customerUid2] } });
    await Payment.deleteMany({ bookingId: { $regex: /^ZA-INV-TEST-/ } });
  });

  describe("1. Financial Year & Sequential Numbering Semantics", () => {
    it("correctly identifies Indian Financial Year boundaries (April 1 - March 31)", () => {
      // November 2026 (Month 10 in JS Date)
      const novDate = new Date(2026, 10, 15);
      const novFY = calculateFinancialYear(novDate);
      expect(novFY.financialYear).toBe("2026-2027");
      expect(novFY.fyCode).toBe("FY2627");

      // February 2027 (Month 1 in JS Date) -> Still belongs to FY2627
      const febDate = new Date(2027, 1, 20);
      const febFY = calculateFinancialYear(febDate);
      expect(febFY.financialYear).toBe("2026-2027");
      expect(febFY.fyCode).toBe("FY2627");

      // April 2027 (Month 3 in JS Date) -> Begins FY2728
      const aprDate = new Date(2027, 3, 1);
      const aprFY = calculateFinancialYear(aprDate);
      expect(aprFY.financialYear).toBe("2027-2028");
      expect(aprFY.fyCode).toBe("FY2728");
    });

    it("atomically increments and generates sequential 6-digit invoice numbers", async () => {
      const testFy = "FY9900";
      await InvoiceSequence.deleteOne({ _id: testFy });

      const inv1 = await getNextInvoiceNumber(testFy);
      expect(inv1.invoiceNumber).toBe("ZA-FY9900-000001");
      expect(inv1.sequenceNumber).toBe(1);

      const inv2 = await getNextInvoiceNumber(testFy);
      expect(inv2.invoiceNumber).toBe("ZA-FY9900-000002");
      expect(inv2.sequenceNumber).toBe(2);

      await InvoiceSequence.deleteOne({ _id: testFy });
    });
  });

  describe("2. GST Tax Calculation & Supply Type Discrimination", () => {
    it("computes intra-state supply (CGST 9% + SGST 9%) for Uttar Pradesh / Delhi NCR", () => {
      const bookingUP = {
        serviceAreaId: "greater-noida",
        address: { city: "Greater Noida" },
      };
      expect(isInterStateSupply(bookingUP)).toBe(false);
    });

    it("computes inter-state supply (IGST 18%) for Bengaluru / Karnataka", () => {
      const bookingBLR = {
        serviceAreaId: "bengaluru-central",
        address: { city: "Bengaluru" },
      };
      expect(isInterStateSupply(bookingBLR)).toBe(true);
    });

    it("formats Indian Rupee amounts in words accurately", () => {
      expect(formatAmountInWords(51800)).toBe("Five Hundred and Eighteen Rupees Only");
      expect(formatAmountInWords(49900)).toBe("Four Hundred and Ninety-Nine Rupees Only");
      expect(formatAmountInWords(100000)).toBe("One Thousand Rupees Only");
      expect(formatAmountInWords(0)).toBe("Zero Rupees Only");
    });
  });

  describe("3. Authoritative Invoice Generation & Idempotency", () => {
    const bookingId1 = "ZA-INV-TEST-001";

    it("generates and persists an immutable GST invoice for a booking", async () => {
      await Booking.create({
        bookingId: bookingId1,
        customerUid: customerUid1,
        serviceAreaId: "greater-noida",
        quoteId: `quote-${bookingId1}`,
        availabilitySlotId: "slot-01",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "Deep Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "2 BHK",
            qty: 1,
            unitPaise: 49900,
            totalPaise: 49900,
          },
        ],
        address: {
          label: "Home",
          contactName: "Rahul Sharma",
          contactPhone: "+919876543210",
          flatOrHouse: "Flat 402",
          societyOrBuilding: "ATS Dolce",
          locality: "Zeta I",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.476,
          longitude: 77.505,
        },
        location: { type: "Point", coordinates: [77.505, 28.476] },
        scheduledDate: "2026-11-25",
        scheduledWindowStart: "10:00",
        scheduledWindowEnd: "12:00",
        subtotalPaise: 49900,
        discountPaise: 0,
        serviceFeePaise: 1900,
        totalPaise: 51800,
        amountPaidPaise: 51800,
        status: "COMPLETED",
        paymentStatus: "PAID",
        assignedPartner: {
          partnerUid: "partner-test-01",
          name: "Amit Kumar",
        },
        completedAt: new Date(),
      });

      const invoice = await generateInvoiceForBooking(bookingId1);
      expect(invoice).toBeDefined();
      expect(invoice.invoiceNumber).toMatch(/^ZA-FY2627-\d{6}$/);
      expect(invoice.bookingId).toBe(bookingId1);
      expect(invoice.customerUid).toBe(customerUid1);
      expect(invoice.customer.name).toBe("Rahul Sharma");
      expect(invoice.pricing.totalPaise).toBe(51800);

      // Verify GST breakdown: 18% inclusive
      expect(invoice.pricing.taxableSubtotalPaise).toBe(Math.round(51800 / 1.18));
      expect(invoice.pricing.cgstPaise + invoice.pricing.sgstPaise).toBe(invoice.pricing.totalTaxPaise);
      expect(invoice.taxBreakdown.isInterState).toBe(false);

      // Verify booking was updated with invoiceNumber
      const updatedBooking = await Booking.findOne({ bookingId: bookingId1 }).lean();
      expect(updatedBooking?.invoiceNumber).toBe(invoice.invoiceNumber);
    });

    it("returns identical invoice record on duplicate calls (idempotent)", async () => {
      const inv1 = await generateInvoiceForBooking(bookingId1);
      const inv2 = await generateInvoiceForBooking(bookingId1);

      expect(inv1.invoiceNumber).toBe(inv2.invoiceNumber);
      expect(inv1._id.toString()).toBe(inv2._id.toString());
    });
  });

  describe("4. Customer API Endpoints & Access Control", () => {
    const bookingId1 = "ZA-INV-TEST-001";

    it("GET /v1/bookings/:bookingId/invoice returns JSON invoice for authorized customer", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId1}/invoice`)
        .set("Authorization", `Bearer ${token1}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.bookingId).toBe(bookingId1);
      expect(res.body.data.invoiceNumber).toMatch(/^ZA-FY2627-\d{6}$/);
      expect(res.body.data.pricingBreakdown.totalPaise).toBe(51800);
      expect(res.body.data.provider.gstin).toBe("07AABCZ1234F1Z5");
      expect(res.body.data.provider.sacCode).toBe("998533");
    });

    it("GET /v1/bookings/:bookingId/invoice?format=html returns printable HTML invoice", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId1}/invoice?format=html`)
        .set("Authorization", `Bearer ${token1}`);

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.text).toContain("Tax Invoice");
      expect(res.text).toContain("07AABCZ1234F1Z5"); // GSTIN
      expect(res.text).toContain("998533"); // SAC Code
      expect(res.text).toContain("Rahul Sharma");
      expect(res.text).toContain("ATS Dolce");
      expect(res.text).toContain("window.print()");
    });

    it("enforces customer IDOR defense: customer 2 cannot access customer 1's invoice", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId1}/invoice`)
        .set("Authorization", `Bearer ${token2}`);

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Booking not found.");
    });

    it("rejects unauthenticated invoice requests with HTTP 401", async () => {
      const res = await request(app).get(`/v1/bookings/${bookingId1}/invoice`);
      expect(res.status).toBe(401);
    });
  });

  describe("5. Admin Operations Console Invoice Endpoints", () => {
    const bookingId1 = "ZA-INV-TEST-001";
    let invoiceNumber: string;

    beforeAll(async () => {
      const inv = await Invoice.findOne({ bookingId: bookingId1 }).lean();
      invoiceNumber = inv!.invoiceNumber;
    });

    it("GET /v1/admin/invoices lists invoices with pagination and search", async () => {
      const res = await request(app)
        .get("/v1/admin/invoices?search=ZA-INV-TEST-001")
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeInstanceOf(Array);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
      expect(res.body.data[0].bookingId).toBe(bookingId1);
      expect(res.body.pagination).toBeDefined();
    });

    it("GET /v1/admin/invoices/:invoiceNumber returns invoice details", async () => {
      const res = await request(app)
        .get(`/v1/admin/invoices/${invoiceNumber}`)
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data.invoiceNumber).toBe(invoiceNumber);
      expect(res.body.data.customer.uid).toBe(customerUid1);
    });

    it("GET /v1/admin/invoices/:invoiceNumber?format=html returns printable HTML invoice", async () => {
      const res = await request(app)
        .get(`/v1/admin/invoices/${invoiceNumber}?format=html`)
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.text).toContain(invoiceNumber);
    });

    it("GET /v1/admin/bookings/:bookingId/invoice fetches invoice by booking ID", async () => {
      const res = await request(app)
        .get(`/v1/admin/bookings/${bookingId1}/invoice`)
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data.invoiceNumber).toBe(invoiceNumber);
    });

    it("enforces admin RBAC: rejects requests without valid admin key with HTTP 401", async () => {
      const res = await request(app).get("/v1/admin/invoices");
      expect(res.status).toBe(401);
    });
  });

  describe("6. Refund Lifecycle Invoice Status Synchronization", () => {
    const refundBookingId = "ZA-INV-TEST-REFUND-01";

    it("synchronizes invoice status to REFUNDED upon payment refund", async () => {
      await Booking.create({
        bookingId: refundBookingId,
        customerUid: customerUid1,
        serviceAreaId: "greater-noida",
        quoteId: `quote-${refundBookingId}`,
        availabilitySlotId: "slot-02",
        items: [
          {
            serviceId: "cleaning",
            serviceName: "Cleaning",
            taskOptionId: "opt-1",
            taskOptionName: "1 BHK",
            qty: 1,
            unitPaise: 29900,
            totalPaise: 29900,
          },
        ],
        address: {
          label: "Home",
          contactName: "Rahul Sharma",
          contactPhone: "+919876543210",
          flatOrHouse: "101",
          locality: "Alpha 1",
          city: "Greater Noida",
          state: "Uttar Pradesh",
          pinCode: "201310",
          latitude: 28.476,
          longitude: 77.505,
        },
        location: { type: "Point", coordinates: [77.505, 28.476] },
        scheduledDate: "2026-11-26",
        scheduledWindowStart: "14:00",
        scheduledWindowEnd: "16:00",
        subtotalPaise: 29900,
        serviceFeePaise: 1900,
        totalPaise: 31800,
        amountPaidPaise: 31800,
        status: "COMPLETED",
        paymentStatus: "PAID",
      });

      // Generate invoice
      const inv = await generateInvoiceForBooking(refundBookingId);
      expect(inv.status).toBe("PAID");

      // Simulate admin refund execution
      await Payment.create({
        bookingId: refundBookingId,
        customerUid: customerUid1,
        amountPaise: 31800,
        status: "CAPTURED",
        providerPaymentId: "pay_test_inv_01",
        refundStatus: "NONE",
      });

      const refundRes = await request(app)
        .post(`/v1/admin/payments/${refundBookingId}/refund`)
        .set("x-admin-key", ADMIN_KEY)
        .send({ reason: "Customer requested cancellation refund" });

      expect(refundRes.status).toBe(200);

      // Verify invoice transitioned to REFUNDED
      const updatedInvoice = await Invoice.findOne({ bookingId: refundBookingId }).lean();
      expect(updatedInvoice?.status).toBe("REFUNDED");
      expect(updatedInvoice?.refundDetails?.amountPaise).toBe(31800);
      expect(updatedInvoice?.refundDetails?.refundedAt).toBeDefined();

      // Clean up
      await Invoice.deleteOne({ bookingId: refundBookingId });
      await Booking.deleteOne({ bookingId: refundBookingId });
      await Payment.deleteOne({ bookingId: refundBookingId });
    });
  });
});
