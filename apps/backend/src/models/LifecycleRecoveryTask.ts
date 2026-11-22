import mongoose, { Schema, model, type Document, type Model } from "mongoose";

export type RecoveryTaskType =
  | "SLOT_RELEASE"
  | "PASS_RESTORATION"
  | "SOCIETY_PASS_SYNC"
  | "COUPON_REVERT"
  | "SETTLEMENT_REPAIR"
  | "DISPATCH_REENGAGE";

export type RecoveryTaskStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "DEAD_LETTER";

export interface ILifecycleRecoveryTask extends Document {
  taskId: string;
  taskType: RecoveryTaskType;
  entityId: string;
  payload: Record<string, any>;
  status: RecoveryTaskStatus;
  attempts: number;
  maxAttempts: number;
  nextRunAt: Date;
  lockedAt: Date | null;
  lockedBy: string | null;
  lastError: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const lifecycleRecoveryTaskSchema = new Schema<ILifecycleRecoveryTask>(
  {
    taskId: { type: String, required: true, unique: true, index: true },
    taskType: {
      type: String,
      required: true,
      enum: [
        "SLOT_RELEASE",
        "PASS_RESTORATION",
        "SOCIETY_PASS_SYNC",
        "COUPON_REVERT",
        "SETTLEMENT_REPAIR",
        "DISPATCH_REENGAGE",
      ],
      index: true,
    },
    entityId: { type: String, required: true, index: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: {
      type: String,
      required: true,
      enum: ["PENDING", "PROCESSING", "COMPLETED", "DEAD_LETTER"],
      default: "PENDING",
      index: true,
    },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 5 },
    nextRunAt: { type: Date, default: Date.now, index: true },
    lockedAt: { type: Date, default: null },
    lockedBy: { type: String, default: null },
    lastError: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Compound index for polling eligible pending tasks
lifecycleRecoveryTaskSchema.index({ status: 1, nextRunAt: 1 });

// Compound index for entity task deduplication and active status checks
lifecycleRecoveryTaskSchema.index({ entityId: 1, taskType: 1 });
lifecycleRecoveryTaskSchema.index({ entityId: 1, taskType: 1, status: 1 });

export const LifecycleRecoveryTask: Model<ILifecycleRecoveryTask> =
  (mongoose.models?.LifecycleRecoveryTask as Model<ILifecycleRecoveryTask>) ||
  model<ILifecycleRecoveryTask>("LifecycleRecoveryTask", lifecycleRecoveryTaskSchema);
