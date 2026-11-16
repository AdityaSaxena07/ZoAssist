import { Schema, model, type Document } from "mongoose";

export interface IWebhookEvent extends Document {
  eventId: string;
  source: string;
  eventType: string;
  payload: Record<string, unknown>;
  processedAt: Date;
  status: "SUCCESS" | "FAILED" | "DUPLICATE";
  createdAt: Date;
  updatedAt: Date;
}

const webhookEventSchema = new Schema<IWebhookEvent>(
  {
    eventId: { type: String, required: true, unique: true, index: true },
    source: { type: String, default: "razorpay" },
    eventType: { type: String, required: true, index: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    processedAt: { type: Date, default: Date.now },
    status: { type: String, enum: ["SUCCESS", "FAILED", "DUPLICATE"], default: "SUCCESS" },
  },
  { timestamps: true },
);

export const WebhookEvent = model<IWebhookEvent>("WebhookEvent", webhookEventSchema);
