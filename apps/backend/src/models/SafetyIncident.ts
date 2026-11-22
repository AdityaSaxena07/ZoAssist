import { Schema, model } from "mongoose";

export interface ISafetyTimelineEntry {
  action: "REPORTED" | "ACKNOWLEDGED" | "ASSIGNED" | "NOTE_ADDED" | "RESOLVED" | "FALSE_ALARM" | "PARTNER_DUTY_EVICTED";
  performedBy: string;
  timestamp: Date;
  notes?: string | null;
}

export interface ISafetyIncident {
  incidentId: string;
  bookingId?: string | null;
  reporterUid?: string | null;
  reporterRole: "CUSTOMER" | "PARTNER" | "ANONYMOUS";
  severity: "P0" | "P1" | "P2";
  status: "REPORTED" | "ACKNOWLEDGED" | "INVESTIGATING" | "RESOLVED" | "FALSE_ALARM";
  source: "CUSTOMER_APP" | "PARTNER_APP" | "WEB" | "MANUAL";
  dialerTarget: string;
  triggeredAt: Date;
  acknowledgedAt?: Date | null;
  acknowledgedBy?: string | null;
  assignedOperator?: string | null;
  resolvedAt?: Date | null;
  resolvedBy?: string | null;
  resolutionNotes?: string | null;
  location?: {
    latitude: number;
    longitude: number;
    accuracyMetres?: number | null;
  } | null;
  telemetryMissing: boolean;
  metadata?: Record<string, any>;
  timeline: ISafetyTimelineEntry[];
  targetResponseSeconds: number;
  createdAt?: Date;
  updatedAt?: Date;
}

const safetyTimelineSchema = new Schema<ISafetyTimelineEntry>(
  {
    action: {
      type: String,
      enum: ["REPORTED", "ACKNOWLEDGED", "ASSIGNED", "NOTE_ADDED", "RESOLVED", "FALSE_ALARM", "PARTNER_DUTY_EVICTED"],
      required: true,
    },
    performedBy: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    notes: { type: String, default: null },
  },
  { _id: false },
);

const safetyIncidentSchema = new Schema<ISafetyIncident>(
  {
    incidentId: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, index: true, default: null },
    reporterUid: { type: String, index: true, default: null },
    reporterRole: {
      type: String,
      enum: ["CUSTOMER", "PARTNER", "ANONYMOUS"],
      default: "CUSTOMER",
    },
    severity: {
      type: String,
      enum: ["P0", "P1", "P2"],
      default: "P0",
      index: true,
    },
    status: {
      type: String,
      enum: ["REPORTED", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED", "FALSE_ALARM"],
      default: "REPORTED",
      index: true,
    },
    source: {
      type: String,
      enum: ["CUSTOMER_APP", "PARTNER_APP", "WEB", "MANUAL"],
      default: "CUSTOMER_APP",
    },
    dialerTarget: { type: String, default: "112" },
    triggeredAt: { type: Date, default: Date.now, index: true },
    acknowledgedAt: { type: Date, default: null },
    acknowledgedBy: { type: String, default: null },
    assignedOperator: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: String, default: null },
    resolutionNotes: { type: String, default: null },
    location: {
      latitude: { type: Number },
      longitude: { type: Number },
      accuracyMetres: { type: Number, default: null },
    },
    telemetryMissing: { type: Boolean, default: false },
    metadata: { type: Schema.Types.Mixed, default: {} },
    timeline: { type: [safetyTimelineSchema], default: [] },
    targetResponseSeconds: { type: Number, default: 300 },
  },
  { timestamps: true },
);

safetyIncidentSchema.index({ status: 1, severity: 1, triggeredAt: -1 });

export const SafetyIncident = model<ISafetyIncident>("SafetyIncident", safetyIncidentSchema);
