import { Schema, model } from "mongoose";

const statusHistorySchema = new Schema(
  {
    status: { type: String, required: true },
    changedBy: { type: String, required: true },
    changedAt: { type: Date, default: Date.now },
    note: { type: String, default: "" },
  },
  { _id: false },
);

const assignmentSchema = new Schema(
  {
    assignmentId: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true },
    partnerUid: { type: String, required: true },
    status: {
      type: String,
      enum: [
        "OFFERED",
        "ASSIGNED",
        "ACCEPTED",
        "EN_ROUTE",
        "ARRIVED",
        "IN_PROGRESS",
        "COMPLETION_REQUESTED",
        "COMPLETED",
        "REJECTED",
        "EXPIRED",
        "CANCELLED",
      ],
      default: "ASSIGNED",
      index: true,
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
    assignmentExpiresAt: { type: Date, index: true, default: null },
    offeredAt: { type: Date, default: Date.now },
    acceptedAt: { type: Date, default: null },
    rejectedAt: { type: Date, default: null },
    expiredAt: { type: Date, default: null },
  },
  { timestamps: true },
);

assignmentSchema.index({ partnerUid: 1, status: 1 });
assignmentSchema.index({ bookingId: 1, status: 1 });
assignmentSchema.index({ status: 1, assignmentExpiresAt: 1 });

// Concurrency Guard 1: A booking can have at most one active assignment
assignmentSchema.index(
  { bookingId: 1 },
  {
    name: "uniq_active_booking_assignment",
    unique: true,
    partialFilterExpression: {
      status: { $in: ["ASSIGNED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    },
  },
);

// Concurrency Guard 2: A partner can have at most one in-flight active execution
assignmentSchema.index(
  { partnerUid: 1 },
  {
    name: "uniq_active_partner_execution",
    unique: true,
    partialFilterExpression: {
      status: { $in: ["ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"] },
    },
  },
);

export const Assignment = model("Assignment", assignmentSchema);
