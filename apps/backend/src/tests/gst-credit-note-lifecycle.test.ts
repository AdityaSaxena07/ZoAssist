import "dotenv/config";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { createApp } from "../app.js";
import { connectMongo } from "../lib/mongodb.js";
import { Booking } from "../models/Booking.js";
import { Invoice, InvoiceSequence } from "../models/Invoice.js";
import { CreditNote, CreditNoteSequence } from "../models/CreditNote.js";
import { InvoiceVoidLedger } from "../models/InvoiceVoidLedger.js";
import {
  generateCreditNoteForRefund,
  getNextCreditNoteNumber,
  renderCreditNoteHtml,
} from "../services/credit-note.js";
import { generateInvoiceForBooking } from "../services/invoice.js";
import { signSessionToken } from "../lib/jwt-session.js";

const ADMIN_KEY = "a1b2c3d4e5f678901234567890abcdef1234567890abcdef1234567890abcdef";
process.env["ADMIN_API_KEY"] = ADMIN_KEY;

const app = createApp();
const customerUid1 = "USR-CN-CUST-001";
const customerUid2 = "USR-CN-CUST-002";
let customerToken1: string;
let customerToken2: string;

function createTestBooking(bookingId: string, customerUid: string, overrides: Record<string, any> = {}) {
  return {
    bookingId,
    customerUid,
    serviceAreaId: "greater-noida",
    quoteId: `quote-${bookingId}`,
    availabilitySlotId: `slot-${bookingId}`,
    status: "COMPLETED" as const,
    paymentStatus: "PAID" as const,
    paymentId: `pay_${bookingId}`,
    totalPaise: 59000,
    subtotalPaise: 50000,
    discountPaise: 0,
    serviceFeePaise: 0,
    amountPaidPaise: 59000,
    scheduledDate: "2026-11-26",
    scheduledWindowStart: "10:00",
    scheduledWindowEnd: "11:00",
    address: {
      label: "Home",
      contactName: "Pooja Verma",
      contactPhone: "+919876543222",
      flatOrHouse: "Tower C-501",
      societyOrBuilding: "Jaypee Greens",
      locality: "Pari Chowk",
      city: "Greater Noida",
      state: "Uttar Pradesh",
      pinCode: "201308",
      latitude: 28.465,
      longitude: 77.512,
    },
    location: { type: "Point" as const, coordinates: [77.512, 28.465] },
    items: [
      {
        serviceId: "cleaning",
        serviceName: "Kitchen Deep Cleaning",
        taskOptionId: "opt-std",
        taskOptionName: "Standard",
        hsnSacCode: "998533",
        qty: 1,
        unitPaise: 59000,
        totalPaise: 59000,
      },
    ],
    ...overrides,
  };
}

describe("Authoritative GST Credit Note & Void Ledger Lifecycle (TSK-CREDIT-NOTE-001)", () => {
  beforeAll(async () => {
    await connectMongo();
    customerToken1 = signSessionToken({ uid: customerUid1, phone: "+919876543222", role: "CUSTOMER" } as any);
    customerToken2 = signSessionToken({ uid: customerUid2, phone: "+919876543223", role: "CUSTOMER" } as any);
  });

  afterAll(async () => {
    await CreditNote.deleteMany({ bookingId: { $regex: /^ZA-CN-TEST-/ } });
    await Invoice.deleteMany({ bookingId: { $regex: /^ZA-CN-TEST-/ } });
    await Booking.deleteMany({ bookingId: { $regex: /^ZA-CN-TEST-/ } });
    await InvoiceVoidLedger.deleteMany({ bookingId: { $regex: /^ZA-CN-TEST-/ } });
    await CreditNoteSequence.deleteMany({ _id: { $regex: /^FY/ } });
  });

  describe("1. Sequential Credit Note Numbering & Statutory Formats", () => {
    it("atomically increments and generates sequential 6-digit Credit Note numbers", async () => {
      const testFy = "FY8899";
      await CreditNoteSequence.deleteOne({ _id: testFy });

      const cn1 = await getNextCreditNoteNumber(testFy);
      expect(cn1.creditNoteNumber).toBe("ZA-CN-FY8899-000001");
      expect(cn1.sequenceNumber).toBe(1);

      const cn2 = await getNextCreditNoteNumber(testFy);
      expect(cn2.creditNoteNumber).toBe("ZA-CN-FY8899-000002");
      expect(cn2.sequenceNumber).toBe(2);

      await CreditNoteSequence.deleteOne({ _id: testFy });
    });
  });

  describe("2. Authoritative Credit Note Generation & GST Breakdown", () => {
    const bookingId = "ZA-CN-TEST-001";

    it("generates an immutable GST Credit Note referencing original invoice with accurate CGST/SGST split", async () => {
      await Booking.create(createTestBooking(bookingId, customerUid1));

      // Generate credit note for full refund of 59000 paise (₹590.00)
      const creditNote = await generateCreditNoteForRefund({
        bookingId,
        refundPaise: 59000,
        reason: "ORDER_CANCELLED",
        refundId: "rfnd_test_001",
        gatewayRefundId: "rpay_rfnd_12345",
      });

      expect(creditNote).toBeDefined();
      expect(creditNote.creditNoteNumber).toMatch(/^ZA-CN-FY\d{4}-\d{6}$/);
      expect(creditNote.originalInvoiceNumber).toMatch(/^ZA-FY\d{4}-\d{6}$/);
      expect(creditNote.status).toBe("ISSUED");
      expect(creditNote.reason).toBe("ORDER_CANCELLED");

      // Verify financial and tax credit numbers
      expect(creditNote.creditPricing.refundPaise).toBe(59000);
      expect(creditNote.creditPricing.taxableCreditPaise).toBe(50000);
      expect(creditNote.creditPricing.totalTaxCreditPaise).toBe(9000);
      // Intra-state UP -> 4500 CGST + 4500 SGST
      expect(creditNote.creditPricing.cgstCreditPaise).toBe(4500);
      expect(creditNote.creditPricing.sgstCreditPaise).toBe(4500);
      expect(creditNote.creditPricing.igstCreditPaise).toBe(0);
      expect(creditNote.taxBreakdown.isInterState).toBe(false);

      // Verify refund details linkage
      expect(creditNote.refundDetails.refundId).toBe("rfnd_test_001");
      expect(creditNote.refundDetails.gatewayRefundId).toBe("rpay_rfnd_12345");
    });

    it("handles partial refunds with proportional GST tax credit calculation", async () => {
      const partialBookingId = "ZA-CN-TEST-002";
      await Booking.create(createTestBooking(partialBookingId, customerUid1, { totalPaise: 118000 }));

      // Partial refund of ₹236 (23600 paise)
      // Net taxable = 23600 / 1.18 = 20000 paise
      // GST credit = 3600 paise (1800 CGST + 1800 SGST)
      const creditNote = await generateCreditNoteForRefund({
        bookingId: partialBookingId,
        refundPaise: 23600,
        reason: "PARTIAL_REFUND",
        refundId: "rfnd_partial_001",
      });

      expect(creditNote.creditPricing.refundPaise).toBe(23600);
      expect(creditNote.creditPricing.taxableCreditPaise).toBe(20000);
      expect(creditNote.creditPricing.totalTaxCreditPaise).toBe(3600);
      expect(creditNote.creditPricing.cgstCreditPaise).toBe(1800);
      expect(creditNote.creditPricing.sgstCreditPaise).toBe(1800);
      expect(creditNote.reason).toBe("PARTIAL_REFUND");
    });

    it("computes Inter-State IGST credit for Karnataka / Bengaluru bookings", async () => {
      const blrBookingId = "ZA-CN-TEST-003";
      await Booking.create(
        createTestBooking(blrBookingId, customerUid1, {
          serviceAreaId: "bengaluru-central",
          address: {
            label: "Apartment",
            contactName: "Arjun Nair",
            contactPhone: "+919876543222",
            flatOrHouse: "Flat 102",
            societyOrBuilding: "Acropolis Apartments",
            locality: "Indiranagar",
            city: "Bengaluru",
            state: "Karnataka",
            pinCode: "560038",
            latitude: 12.978,
            longitude: 77.64,
          },
        }),
      );

      const creditNote = await generateCreditNoteForRefund({
        bookingId: blrBookingId,
        refundPaise: 59000,
        reason: "SERVICE_DEFICIENCY",
      });

      expect(creditNote.taxBreakdown.isInterState).toBe(true);
      expect(creditNote.creditPricing.igstCreditPaise).toBe(9000);
      expect(creditNote.creditPricing.cgstCreditPaise).toBe(0);
      expect(creditNote.creditPricing.sgstCreditPaise).toBe(0);
    });

    it("returns identical record on duplicate calls with same refundId (idempotent)", async () => {
      const duplicateBookingId = "ZA-CN-TEST-004";
      await Booking.create(createTestBooking(duplicateBookingId, customerUid1));

      const first = await generateCreditNoteForRefund({
        bookingId: duplicateBookingId,
        refundPaise: 59000,
        refundId: "rfnd_dup_001",
      });

      const second = await generateCreditNoteForRefund({
        bookingId: duplicateBookingId,
        refundPaise: 59000,
        refundId: "rfnd_dup_001",
      });

      expect(first.creditNoteNumber).toBe(second.creditNoteNumber);
      const count = await CreditNote.countDocuments({ "refundDetails.refundId": "rfnd_dup_001" });
      expect(count).toBe(1);
    });
  });

  describe("3. Customer API Endpoints & Access Control", () => {
    const bookingId = "ZA-CN-TEST-001";

    it("GET /v1/bookings/:bookingId/credit-note returns JSON credit note for authorized customer", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId}/credit-note`)
        .set("Authorization", `Bearer ${customerToken1}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeDefined();
      expect(res.body.data.creditNoteNumber).toMatch(/^ZA-CN-FY/);
      expect(res.body.data.originalInvoiceNumber).toMatch(/^ZA-FY/);
      expect(res.body.data.creditPricing.refundPaise).toBe(59000);
    });

    it("GET /v1/bookings/:bookingId/credit-note?format=html returns printable HTML document", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId}/credit-note?format=html`)
        .set("Authorization", `Bearer ${customerToken1}`);

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.text).toContain("GST Credit Note");
      expect(res.text).toContain("Section 34 of the Central Goods and Services Tax Act, 2017");
      expect(res.text).toContain("Authorised Electronic Credit Seal");
    });

    it("enforces customer IDOR defense: customer 2 cannot access customer 1's credit note", async () => {
      const res = await request(app)
        .get(`/v1/bookings/${bookingId}/credit-note`)
        .set("Authorization", `Bearer ${customerToken2}`);

      expect(res.status).toBe(404);
      expect(res.body.error).toContain("Booking not found");
    });

    it("rejects unauthenticated credit note requests with HTTP 401", async () => {
      const res = await request(app).get(`/v1/bookings/${bookingId}/credit-note`);
      expect(res.status).toBe(401);
    });
  });

  describe("4. Admin Operations Console Credit Note Endpoints", () => {
    it("GET /v1/admin/credit-notes lists credit notes with pagination and search", async () => {
      const res = await request(app)
        .get("/v1/admin/credit-notes?limit=10")
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeInstanceOf(Array);
      expect(res.body.pagination).toBeDefined();
      expect(res.body.pagination.page).toBe(1);
    });

    it("GET /v1/admin/credit-notes/:creditNoteNumber returns single credit note record", async () => {
      const sample = await CreditNote.findOne({ bookingId: "ZA-CN-TEST-001" }).lean();
      expect(sample).toBeDefined();

      const res = await request(app)
        .get(`/v1/admin/credit-notes/${sample!.creditNoteNumber}`)
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data.creditNoteNumber).toBe(sample!.creditNoteNumber);
    });

    it("GET /v1/admin/credit-notes/:creditNoteNumber?format=html returns official printable HTML", async () => {
      const sample = await CreditNote.findOne({ bookingId: "ZA-CN-TEST-001" }).lean();
      const res = await request(app)
        .get(`/v1/admin/credit-notes/${sample!.creditNoteNumber}?format=html`)
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.text).toContain(sample!.creditNoteNumber);
    });

    it("GET /v1/admin/bookings/:bookingId/credit-notes returns credit notes issued for a booking", async () => {
      const res = await request(app)
        .get("/v1/admin/bookings/ZA-CN-TEST-001/credit-notes")
        .set("x-admin-key", ADMIN_KEY);

      expect(res.status).toBe(200);
      expect(res.body.data).toBeInstanceOf(Array);
      expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    });

    it("rejects unauthorized admin access without valid admin key (HTTP 401)", async () => {
      const res = await request(app).get("/v1/admin/credit-notes");
      expect(res.status).toBe(401);
    });
  });

  describe("5. GSTR-1 Table 13 Void Sequence Tracking", () => {
    it("records voided sequence numbers in InvoiceVoidLedger for statutory reporting", async () => {
      const voidRec = await InvoiceVoidLedger.create({
        fyCode: "FY2627",
        sequenceNumber: 99999,
        invoiceNumber: "ZA-FY2627-099999",
        bookingId: "ZA-CN-TEST-VOID-001",
        reason: "CONCURRENT_ALLOCATION_ABORT",
        metadata: { note: "Simulated race compensation" },
      });

      expect(voidRec).toBeDefined();
      expect(voidRec.invoiceNumber).toBe("ZA-FY2627-099999");
      expect(voidRec.reason).toBe("CONCURRENT_ALLOCATION_ABORT");

      const fetched = await InvoiceVoidLedger.findOne({ invoiceNumber: "ZA-FY2627-099999" });
      expect(fetched).not.toBeNull();
      expect(fetched?.sequenceNumber).toBe(99999);
    });
  });
});
