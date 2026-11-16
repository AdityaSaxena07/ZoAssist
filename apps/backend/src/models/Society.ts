import { Schema, model } from "mongoose";

const towerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    floors: { type: Number, default: 20 },
    totalFlats: { type: Number, default: 80 },
    wings: { type: [String], default: [] },
  },
  { _id: false },
);

const societyPolygonSchema = new Schema(
  {
    type: { type: String, enum: ["Polygon"], default: "Polygon", required: true },
    coordinates: { type: [[[Number]]], required: true }, // GeoJSON: Array of linear rings [[[lng, lat], ...]]
  },
  { _id: false },
);

const societySchema = new Schema(
  {
    societyId: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true, index: true },
    serviceAreaId: { type: String, required: true, index: true },
    locality: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    pinCode: { type: String, required: true, trim: true },
    center: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },
    boundary: { type: societyPolygonSchema, required: true },
    towers: { type: [towerSchema], default: [] },
    gatePassRequired: { type: Boolean, default: true },
    gateEntrySystem: {
      type: String,
      enum: ["MY_GATE", "NO_BROKER_HOOD", "APNA_COMPLEX", "MANUAL", "NONE"],
      default: "MY_GATE",
    },
    defaultGateInstructions: {
      type: String,
      default: "Please approve specialist entry via society app before arrival.",
      trim: true,
    },
    clusterTag: { type: String, default: "RESIDENTIAL_PREMIUM" },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

societySchema.index({ boundary: "2dsphere" });
societySchema.index({ name: "text", locality: "text" });
societySchema.index({ serviceAreaId: 1, isActive: 1 });

export const Society = model("Society", societySchema);
