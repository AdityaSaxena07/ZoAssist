import { Schema, model, Document } from "mongoose";
import { IInvoiceProvider, IInvoiceCustomer } from "./Invoice.js";

export interface ICreditPricing {
  refundPaise: number;
  taxableCreditPaise: number;
  cgstCreditPaise: number;
  sgstCreditPaise: number;
  igstCreditPaise: number;
  totalTaxCreditPaise: number;
  currency: string;
}

export interface ICreditNote extends Document {
  creditNoteNumber: string; // e.g. "ZA-CN-FY2627-000001"
  originalInvoiceNumber: string; // e.g. "ZA-FY2627-000001"
  bookingId: string;
  customerUid: string;
  financialYear: string; // "2026-2027"
  fyCode: string; // "FY2627"
  sequenceNumber: number;
  issuedAt: Date;
  status: "ISSUED" | "SETTLED" | "VOID";
  reason: "ORDER_CANCELLED" | "PARTIAL_REFUND" | "SERVICE_DEFICIENCY" | "PRICE_ADJUSTMENT";
  provider: IInvoiceProvider;
  customer: IInvoiceCustomer;
  originalPricing: {
    totalPaise: number;
    taxableSubtotalPaise: number;
    totalTaxPaise: number;
  };
  creditPricing: ICreditPricing;
  taxBreakdown: {
    isInterState: boolean;
    cgstRate: number;
    sgstRate: number;
    igstRate: number;
  };
  refundDetails: {
    refundId?: string | null;
    gatewayRefundId?: string | null;
    reason?: string;
    processedAt: Date;
  };
  createdAt: Date;
  updatedAt: Date;
}

const creditNoteSchema = new Schema<ICreditNote>(
  {
    creditNoteNumber: { type: String, required: true, unique: true, index: true },
    originalInvoiceNumber: { type: String, required: true, index: true },
    bookingId: { type: String, required: true, index: true },
    customerUid: { type: String, required: true, index: true },
    financialYear: { type: String, required: true },
    fyCode: { type: String, required: true },
    sequenceNumber: { type: Number, required: true },
    issuedAt: { type: Date, default: Date.now },
    status: {
      type: String,
      enum: ["ISSUED", "SETTLED", "VOID"],
      default: "ISSUED",
      index: true,
    },
    reason: {
      type: String,
      enum: ["ORDER_CANCELLED", "PARTIAL_REFUND", "SERVICE_DEFICIENCY", "PRICE_ADJUSTMENT"],
      default: "ORDER_CANCELLED",
    },
    provider: {
      legalName: { type: String, default: "ZoAssist Technologies Private Limited" },
      tradeName: { type: String, default: "ZoAssist" },
      gstin: { type: String, default: "07AABCZ1234F1Z5" },
      sacCode: { type: String, default: "998533" },
      state: { type: String, default: "Uttar Pradesh" },
      stateCode: { type: String, default: "09" },
      address: { type: String, default: "Alpha 1 Commercial Complex, Greater Noida, Uttar Pradesh - 201310" },
      supportEmail: { type: String, default: "care@zoassist.in" },
      supportPhone: { type: String, default: "+91 1800 200 4567" },
    },
    customer: {
      uid: { type: String, required: true },
      name: { type: String, default: "Valued Customer" },
      phone: { type: String, default: null },
      address: { type: String, default: "" },
      city: { type: String, default: "" },
      state: { type: String, default: "" },
      stateCode: { type: String, default: "" },
      pinCode: { type: String, default: "" },
    },
    originalPricing: {
      totalPaise: { type: Number, required: true },
      taxableSubtotalPaise: { type: Number, required: true },
      totalTaxPaise: { type: Number, required: true },
    },
    creditPricing: {
      refundPaise: { type: Number, required: true },
      taxableCreditPaise: { type: Number, required: true },
      cgstCreditPaise: { type: Number, default: 0 },
      sgstCreditPaise: { type: Number, default: 0 },
      igstCreditPaise: { type: Number, default: 0 },
      totalTaxCreditPaise: { type: Number, required: true },
      currency: { type: String, default: "INR" },
    },
    taxBreakdown: {
      isInterState: { type: Boolean, default: false },
      cgstRate: { type: Number, default: 0.09 },
      sgstRate: { type: Number, default: 0.09 },
      igstRate: { type: Number, default: 0.18 },
    },
    refundDetails: {
      refundId: { type: String, default: null },
      gatewayRefundId: { type: String, default: null },
      reason: { type: String, default: "" },
      processedAt: { type: Date, default: Date.now },
    },
  },
  { timestamps: true },
);

// Atomic sequence tracking for Credit Notes per financial year
const creditNoteSequenceSchema = new Schema(
  {
    _id: { type: String, required: true }, // e.g. "FY2627"
    seq: { type: Number, default: 0 },
  },
  { collection: "credit_note_sequences" },
);

export const CreditNote = model<ICreditNote>("CreditNote", creditNoteSchema);
export const CreditNoteSequence = model("CreditNoteSequence", creditNoteSequenceSchema);
