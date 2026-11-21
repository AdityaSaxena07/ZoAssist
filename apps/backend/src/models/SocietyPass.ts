import mongoose, { Schema, model, type Document, type Model } from "mongoose";

export interface ISocietyPassDocument extends Document {
  passId: string;
  bookingId: string;
  customerUid: string;
  partnerUid: string | null;
  partnerName: string | null;
  partnerPhone: string | null;
  societyId: string;
  societyName: string;
  gateEntrySystem: "MY_GATE" | "NO_BROKER_HOOD" | "APNA_COMPLEX" | "MANUAL" | "NONE";
  gatePassCode: string;
  towerOrBlock: string | null;
  flatNumber: string;
  residentName: string;
  residentPhone: string | null;
  gateInstructions: string;
  status: "PRE_APPROVED" | "GATE_CLEARED" | "EXPIRED";
  gateClearedAt: Date | null;
  codeRegeneratedAt?: Date | null;
  validFrom: Date;
  validUntil: Date;
  createdAt: Date;
  updatedAt: Date;
}

const societyPassSchema = new Schema<ISocietyPassDocument>(
  {
    passId: { type: String, required: true, unique: true, index: true },
    bookingId: { type: String, required: true, unique: true, index: true },
    customerUid: { type: String, required: true, index: true },
    partnerUid: { type: String, default: null, index: true },
    partnerName: { type: String, default: null },
    partnerPhone: { type: String, default: null },
    societyId: { type: String, required: true, index: true },
    societyName: { type: String, required: true, trim: true },
    gateEntrySystem: {
      type: String,
      enum: ["MY_GATE", "NO_BROKER_HOOD", "APNA_COMPLEX", "MANUAL", "NONE"],
      default: "MY_GATE",
    },
    gatePassCode: { type: String, required: true, index: true },
    towerOrBlock: { type: String, default: null, trim: true },
    flatNumber: { type: String, required: true, trim: true },
    residentName: { type: String, required: true, trim: true },
    residentPhone: { type: String, default: null, trim: true },
    gateInstructions: { type: String, default: "", trim: true },
    status: {
      type: String,
      enum: ["PRE_APPROVED", "GATE_CLEARED", "EXPIRED"],
      default: "PRE_APPROVED",
      index: true,
    },
    gateClearedAt: { type: Date, default: null },
    codeRegeneratedAt: { type: Date, default: null },
    validFrom: { type: Date, required: true },
    validUntil: { type: Date, required: true },
  },
  { timestamps: true },
);

societyPassSchema.index({ customerUid: 1, createdAt: -1 });
societyPassSchema.index({ partnerUid: 1, status: 1 });
societyPassSchema.index({ societyId: 1, status: 1 });

export const SocietyPass: Model<ISocietyPassDocument> =
  (mongoose.models?.SocietyPass as Model<ISocietyPassDocument>) ||
  model<ISocietyPassDocument>("SocietyPass", societyPassSchema);
