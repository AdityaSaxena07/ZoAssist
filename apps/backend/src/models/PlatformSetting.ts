import { Schema, model } from "mongoose";

/**
 * One operator-editable platform setting (TSK-PAYMENT-WORKER-UX-001, P4).
 * Only keys declared in services/platform-settings.ts SETTINGS_REGISTRY can be stored; values are
 * validated there. `version` increments on every write (optimistic concurrency).
 */
const platformSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    value: { type: Schema.Types.Mixed, default: null },
    version: { type: Number, default: 1 },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true },
);

export const PlatformSetting = model("PlatformSetting", platformSettingSchema);
