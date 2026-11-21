import mongoose, { Schema, model, type Document } from "mongoose";

export interface IIdempotencyRecord extends Document {
  key: string;
  scope: string; // customerUid or deviceId/anonymous
  requestPath: string;
  requestMethod: string;
  requestHash: string; // SHA-256 hash of canonical payload
  status: "PENDING" | "COMPLETED" | "FAILED";
  statusCode?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: unknown;
  lockedUntil: Date;
  createdAt: Date;
  updatedAt: Date;
}

const idempotencyRecordSchema = new Schema(
  {
    key: { type: String, required: true },
    scope: { type: String, required: true },
    requestPath: { type: String, required: true },
    requestMethod: { type: String, required: true },
    requestHash: { type: String, required: true },
    status: {
      type: String,
      required: true,
      enum: ["PENDING", "COMPLETED", "FAILED"],
      default: "PENDING",
    },
    statusCode: { type: Number },
    responseHeaders: { type: Schema.Types.Mixed },
    responseBody: { type: Schema.Types.Mixed },
    lockedUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

// Compound unique index ensuring key isolation per user scope
idempotencyRecordSchema.index({ scope: 1, key: 1 }, { unique: true });

// 24-hour TTL expiration index (QTE-07 / Master Spec 25.3)
idempotencyRecordSchema.index({ createdAt: 1 }, { expireAfterSeconds: 86400 });

export const IdempotencyRecord =
  (mongoose.models?.IdempotencyRecord as mongoose.Model<IIdempotencyRecord>) ||
  model<IIdempotencyRecord>("IdempotencyRecord", idempotencyRecordSchema);
