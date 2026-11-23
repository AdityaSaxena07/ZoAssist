import { Schema, model, Document } from "mongoose";

export interface IInvoiceItem {
  serviceId?: string;
  serviceName: string;
  taskOptionName: string;
  hsnSacCode: string; // SAC 998533
  qty: number;
  unitPaise: number;
  totalPaise: number;
  taxablePaise: number;
}

export interface IInvoiceProvider {
  legalName: string;
  tradeName: string;
  gstin: string;
  sacCode: string;
  state: string;
  stateCode: string;
  address: string;
  supportEmail: string;
  supportPhone: string;
}

export interface IInvoiceCustomer {
  uid: string;
  name: string;
  phone?: string;
  address: string;
  city: string;
  state?: string;
  stateCode?: string;
  pinCode?: string;
}

export interface IInvoiceTaxBreakdown {
  taxableSubtotalPaise: number;
  cgstRate: number;
  cgstPaise: number;
  sgstRate: number;
  sgstPaise: number;
  igstRate: number;
  igstPaise: number;
  totalTaxPaise: number;
  isInterState: boolean;
}

export interface IInvoicePricing {
  subtotalPaise: number;
  discountPaise: number;
  serviceFeePaise: number;
  taxableSubtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalTaxPaise: number;
  totalPaise: number;
  amountPaidPaise: number;
  currency: string;
}

export interface IInvoice extends Document {
  invoiceNumber: string; // e.g. "ZA-FY2627-000001"
  bookingId: string;
  customerUid: string;
  partnerUid?: string | null;
  partnerName?: string | null;
  financialYear: string; // "2026-2027"
  fyCode: string; // "FY2627"
  sequenceNumber: number;
  issuedAt: Date;
  status: "ISSUED" | "PAID" | "REFUNDED" | "VOID";
  provider: IInvoiceProvider;
  customer: IInvoiceCustomer;
  items: IInvoiceItem[];
  pricing: IInvoicePricing;
  taxBreakdown: IInvoiceTaxBreakdown;
  paymentDetails: {
    paymentId?: string | null;
    method?: string | null;
    status: string;
    paidAt?: Date | null;
  };
  serviceDetails: {
    scheduledDate: string;
    scheduledWindow: string;
    completedAt?: Date | null;
    serviceAreaId?: string;
  };
  refundDetails?: {
    refundedAt: Date;
    amountPaise: number;
    reason?: string;
  };
  createdAt: Date;
  updatedAt: Date;
}

const invoiceItemSchema = new Schema(
  {
    serviceId: { type: String, default: null },
    serviceName: { type: String, required: true },
    taskOptionName: { type: String, required: true },
    hsnSacCode: { type: String, default: "998533" },
    qty: { type: Number, required: true, default: 1 },
    unitPaise: { type: Number, required: true },
    totalPaise: { type: Number, required: true },
    taxablePaise: { type: Number, required: true },
  },
  { _id: false },
);

const invoiceProviderSchema = new Schema(
  {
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
  { _id: false },
);

const invoiceCustomerSchema = new Schema(
  {
    uid: { type: String, required: true },
    name: { type: String, default: "Valued Customer" },
    phone: { type: String, default: null },
    address: { type: String, default: "" },
    city: { type: String, default: "" },
    state: { type: String, default: "" },
    stateCode: { type: String, default: "" },
    pinCode: { type: String, default: "" },
  },
  { _id: false },
);

const invoicePricingSchema = new Schema(
  {
    subtotalPaise: { type: Number, required: true },
    discountPaise: { type: Number, default: 0 },
    serviceFeePaise: { type: Number, default: 0 },
    taxableSubtotalPaise: { type: Number, required: true },
    cgstPaise: { type: Number, default: 0 },
    sgstPaise: { type: Number, default: 0 },
    igstPaise: { type: Number, default: 0 },
    totalTaxPaise: { type: Number, required: true },
    totalPaise: { type: Number, required: true },
    amountPaidPaise: { type: Number, default: 0 },
    currency: { type: String, default: "INR" },
  },
  { _id: false },
);

const invoiceTaxBreakdownSchema = new Schema(
  {
    taxableSubtotalPaise: { type: Number, required: true },
    cgstRate: { type: Number, default: 0.09 },
    cgstPaise: { type: Number, default: 0 },
    sgstRate: { type: Number, default: 0.09 },
    sgstPaise: { type: Number, default: 0 },
    igstRate: { type: Number, default: 0.18 },
    igstPaise: { type: Number, default: 0 },
    totalTaxPaise: { type: Number, required: true },
    isInterState: { type: Boolean, default: false },
  },
  { _id: false },
);

const invoiceSchema = new Schema(
  {
    invoiceNumber: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    partnerUid: { type: String, default: null, index: true },
    partnerName: { type: String, default: null },
    financialYear: { type: String, required: true },
    fyCode: { type: String, required: true, index: true },
    sequenceNumber: { type: Number, required: true },
    issuedAt: { type: Date, required: true, default: Date.now },
    status: {
      type: String,
      enum: ["ISSUED", "PAID", "REFUNDED", "VOID"],
      default: "ISSUED",
      index: true,
    },
    provider: { type: invoiceProviderSchema, required: true },
    customer: { type: invoiceCustomerSchema, required: true },
    items: { type: [invoiceItemSchema], required: true },
    pricing: { type: invoicePricingSchema, required: true },
    taxBreakdown: { type: invoiceTaxBreakdownSchema, required: true },
    paymentDetails: {
      paymentId: { type: String, default: null },
      method: { type: String, default: "ONLINE" },
      status: { type: String, default: "PENDING" },
      paidAt: { type: Date, default: null },
    },
    serviceDetails: {
      scheduledDate: { type: String, required: true },
      scheduledWindow: { type: String, required: true },
      completedAt: { type: Date, default: null },
      serviceAreaId: { type: String, default: null },
    },
    refundDetails: {
      refundedAt: { type: Date, default: null },
      amountPaise: { type: Number, default: null },
      reason: { type: String, default: null },
    },
  },
  { timestamps: true },
);

invoiceSchema.index({ customerUid: 1, issuedAt: -1 });
invoiceSchema.index({ status: 1, issuedAt: -1 });
invoiceSchema.index({ fyCode: 1, sequenceNumber: 1 });

export const Invoice = model<IInvoice>("Invoice", invoiceSchema);

// Sequence generator for financial year sequential invoice numbers
const invoiceSequenceSchema = new Schema({
  _id: { type: String, required: true }, // e.g. "FY2627"
  seq: { type: Number, default: 0 },
});

export const InvoiceSequence = model("InvoiceSequence", invoiceSequenceSchema);
