import { Schema, model, Document } from "mongoose";

export interface IInvoiceVoidRecord extends Document {
  fyCode: string;
  sequenceNumber: number;
  invoiceNumber: string;
  bookingId?: string | null;
  voidedAt: Date;
  reason: "CONCURRENT_ALLOCATION_ABORT" | "SPOILED_SEQUENCE" | "ROLLBACK";
  metadata?: Record<string, any>;
}

const invoiceVoidLedgerSchema = new Schema<IInvoiceVoidRecord>(
  {
    fyCode: { type: String, required: true, index: true },
    sequenceNumber: { type: Number, required: true },
    invoiceNumber: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, default: null, index: true },
    voidedAt: { type: Date, default: Date.now },
    reason: {
      type: String,
      enum: ["CONCURRENT_ALLOCATION_ABORT", "SPOILED_SEQUENCE", "ROLLBACK"],
      required: true,
    },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, collection: "invoice_void_ledger" },
);

export const InvoiceVoidLedger = model<IInvoiceVoidRecord>("InvoiceVoidLedger", invoiceVoidLedgerSchema);
