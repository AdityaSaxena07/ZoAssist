import { Schema, model } from "mongoose";

const serviceAreaSchema = new Schema(
  {
    cityId: { type: String, required: true, unique: true, index: true },
    displayName: { type: String, required: true, trim: true },
    state: { type: String, required: true, default: "Default State", index: true },
    stateActive: { type: Boolean, default: true, index: true },
    region: { type: String, required: true, default: "Default Region", index: true },
    regionActive: { type: Boolean, default: true, index: true },
    isActive: { type: Boolean, default: false, index: true },
    isPaused: { type: Boolean, default: false },
    boundingBox: {
      swLat: { type: Number, required: true },
      swLng: { type: Number, required: true },
      neLat: { type: Number, required: true },
      neLng: { type: Number, required: true },
    },
    serviceIds: { type: [String], default: [] },
    localities: [
      {
        name: { type: String, required: true },
        pinCode: { type: String, default: null },
        isActive: { type: Boolean, default: true },
        isPaused: { type: Boolean, default: false },
        serviceIds: { type: [String], default: [] },
      },
    ],
    pricingOverrides: [
      {
        serviceId: { type: String, required: true },
        taskOptionId: { type: String, default: null },
        unitPaise: { type: Number, required: true },
      },
    ],
    launchedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const ServiceArea = model("ServiceArea", serviceAreaSchema);
