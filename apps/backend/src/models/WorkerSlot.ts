import mongoose, { Schema, model, type Document, type Model } from "mongoose";

export interface IWeeklyShift {
  dayOfWeek: number; // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
  isWorking: boolean;
  shifts: Array<{ start: string; end: string }>;
}

export interface IDateOverride {
  date: string; // YYYY-MM-DD
  type: "OFF" | "HOLIDAY" | "LEAVE" | "CUSTOM_HOURS";
  shifts?: Array<{ start: string; end: string }> | undefined;
  reason?: string | undefined;
}

const weeklyShiftSchema = new Schema(
  {
    dayOfWeek: { type: Number, required: true, min: 0, max: 6 },
    isWorking: { type: Boolean, default: true },
    shifts: [
      {
        start: { type: String, required: true },
        end: { type: String, required: true },
        _id: false,
      },
    ],
  },
  { _id: false },
);

const dateOverrideSchema = new Schema(
  {
    date: { type: String, required: true },
    type: {
      type: String,
      enum: ["OFF", "HOLIDAY", "LEAVE", "CUSTOM_HOURS"],
      required: true,
    },
    shifts: [
      {
        start: { type: String, required: true },
        end: { type: String, required: true },
        _id: false,
      },
    ],
    reason: { type: String, default: "" },
  },
  { _id: false },
);

export interface IWorkerScheduleDocument extends Document {
  partnerUid: string;
  serviceAreaId: string;
  weeklySchedule: IWeeklyShift[];
  dateOverrides: IDateOverride[];
  bufferMinutes: number;
  maxDailyBookings: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const workerScheduleSchema = new Schema<IWorkerScheduleDocument>(
  {
    partnerUid: { type: String, required: true, unique: true, index: true },
    serviceAreaId: { type: String, required: true, index: true },
    weeklySchedule: { type: [weeklyShiftSchema], default: [] },
    dateOverrides: { type: [dateOverrideSchema], default: [] },
    bufferMinutes: { type: Number, default: 15 },
    maxDailyBookings: { type: Number, default: 6 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

workerScheduleSchema.index({ serviceAreaId: 1, isActive: 1 });

export const WorkerSchedule: Model<IWorkerScheduleDocument> =
  (mongoose.models?.WorkerSchedule as Model<IWorkerScheduleDocument>) ||
  model<IWorkerScheduleDocument>("WorkerSchedule", workerScheduleSchema);

export interface IWorkerSlotReservationDocument extends Document {
  reservationId: string;
  bookingId: string | null;
  partnerUid: string;
  serviceAreaId: string;
  date: string;
  windowStart: string;
  windowEnd: string;
  startMinutes: number;
  endMinutes: number;
  bufferStartMinutes: number;
  bufferEndMinutes: number;
  status: "HELD" | "CONFIRMED" | "RELEASED" | "EXPIRED";
  heldUntil?: Date;
  confirmedAt?: Date | null;
  releasedAt?: Date | null;
  releaseReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const workerSlotReservationSchema = new Schema<IWorkerSlotReservationDocument>(
  {
    reservationId: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, index: true, default: null },
    partnerUid: { type: String, required: true, index: true },
    serviceAreaId: { type: String, required: true, index: true },
    date: { type: String, required: true, index: true }, // YYYY-MM-DD
    windowStart: { type: String, required: true }, // e.g. "09:00"
    windowEnd: { type: String, required: true }, // e.g. "11:00"
    startMinutes: { type: Number, required: true },
    endMinutes: { type: Number, required: true },
    bufferStartMinutes: { type: Number, required: true },
    bufferEndMinutes: { type: Number, required: true },
    status: {
      type: String,
      enum: ["HELD", "CONFIRMED", "RELEASED", "EXPIRED"],
      default: "HELD",
      index: true,
    },
    heldUntil: { type: Date, index: true },
    confirmedAt: { type: Date, default: null },
    releasedAt: { type: Date, default: null },
    releaseReason: { type: String, default: null },
  },
  { timestamps: true },
);

workerSlotReservationSchema.index({ partnerUid: 1, date: 1, status: 1 });
workerSlotReservationSchema.index({ serviceAreaId: 1, date: 1, status: 1 });
workerSlotReservationSchema.index({ partnerUid: 1, date: 1, status: 1, bufferStartMinutes: 1, bufferEndMinutes: 1 });
workerSlotReservationSchema.index({ status: 1, heldUntil: 1 });

export const WorkerSlotReservation: Model<IWorkerSlotReservationDocument> =
  (mongoose.models?.WorkerSlotReservation as Model<IWorkerSlotReservationDocument>) ||
  model<IWorkerSlotReservationDocument>("WorkerSlotReservation", workerSlotReservationSchema);
