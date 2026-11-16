import { Schema, model } from "mongoose";

const supportTicketSchema = new Schema(
  {
    ticketId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    customerName: { type: String, default: "Customer" },
    customerPhone: { type: String, default: "" },
    bookingId: { type: String, index: true, default: null },
    category: {
      type: String,
      enum: [
        "BOOKING_PROBLEM",
        "LATE_ARRIVAL",
        "NO_SHOW",
        "SERVICE_QUALITY",
        "PAYMENT_REFUND",
        "CANCELLATION",
        "SAFETY",
        "ACCOUNT",
        "OTHER",
      ],
      required: true,
    },
    subject: { type: String, required: true, trim: true, maxlength: 140 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    priority: {
      type: String,
      enum: ["LOW", "NORMAL", "MEDIUM", "HIGH", "URGENT"],
      default: "NORMAL",
      index: true,
    },
    status: {
      type: String,
      enum: ["OPEN", "IN_PROGRESS", "WAITING_ON_CUSTOMER", "RESOLVED", "CLOSED"],
      default: "OPEN",
      index: true,
    },
    resolutionNote: { type: String, default: null },
    resolvedBy: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    assignedAgent: { type: String, default: null },
    sla: { type: String, default: "15 minutes" },
  },
  { timestamps: true },
);

supportTicketSchema.index({ customerUid: 1, createdAt: -1 });

export const SupportTicket = model("SupportTicket", supportTicketSchema);
