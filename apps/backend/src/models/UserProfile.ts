import { Schema, model, type Document } from "mongoose";

export interface IUserProfile extends Document {
  uid: string;
  displayName: string;
  phone: string;
  householdId?: string | null;
  isPrimaryAccount: boolean;
  profileType: "INDIVIDUAL" | "FAMILY_MEMBER";
  email?: string | null;
  fcmTokens: string[];
  savedAddresses: any[];
  notificationPreferences: any;
  createdAt: Date;
  updatedAt: Date;
}

const savedAddressSchema = new Schema(
  {
    id: { type: String, required: true },
    label: { type: String, required: true, trim: true },
    flatOrHouse: { type: String, required: true, trim: true },
    societyOrBuilding: { type: String, default: "", trim: true },
    streetAddress: { type: String, default: "", trim: true },
    locality: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    pinCode: { type: String, required: true, trim: true },
    countryCode: { type: String, default: "IN", trim: true },
    landmark: { type: String, default: "", trim: true },
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    isDefault: { type: Boolean, default: false },
    gateInstructions: { type: String, default: "", trim: true },
    serviceInstructions: { type: String, default: "", trim: true },
    contactName: { type: String, default: "", trim: true },
    contactPhone: { type: String, default: "", trim: true },
    bookingFor: { type: String, enum: ["SELF", "SOMEONE_ELSE"], default: "SELF" },
  },
  { _id: false },
);

const notificationPrefSchema = new Schema(
  {
    bookingUpdates: { type: Boolean, default: true },
    promotions: { type: Boolean, default: false },
    reminders: { type: Boolean, default: true },
    push: { type: Boolean, default: true },
    sms: { type: Boolean, default: true },
    whatsapp: { type: Boolean, default: true },
    email: { type: Boolean, default: false },
  },
  { _id: false },
);

const userProfileSchema = new Schema(
  {
    uid: { type: String, required: true, unique: true, index: true },
    displayName: { type: String, required: true, trim: true },
    phone: { type: String, default: "", trim: true },
    householdId: { type: String, default: null, index: true },
    isPrimaryAccount: { type: Boolean, default: true },
    profileType: {
      type: String,
      enum: ["INDIVIDUAL", "FAMILY_MEMBER"],
      default: "INDIVIDUAL",
    },
    email: { type: String, default: null, trim: true },
    fcmTokens: { type: [String], default: [] },
    savedAddresses: { type: [savedAddressSchema], default: [] },
    notificationPreferences: { type: notificationPrefSchema, default: {} },
  },
  { timestamps: true },
);

userProfileSchema.index({ phone: 1 });

export const UserProfile = model<IUserProfile>("UserProfile", userProfileSchema);
