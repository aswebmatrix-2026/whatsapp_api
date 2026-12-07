import mongoose from "mongoose";

const { Schema } = mongoose;

const activityLogSchema = new Schema(
  {
    actorId: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    action: { type: String, required: true, trim: true, maxlength: 80 }, // e.g. "auth.login"
    entityType: { type: String, trim: true, maxlength: 40, default: undefined },
    entityId: { type: Schema.Types.ObjectId, default: undefined },
    description: { type: String, required: true, trim: true, maxlength: 300 },
    tone: { type: String, enum: ["primary", "info", "warning", "danger"], default: "info" },
    // Never put passwords, tokens or full request bodies here.
    metadata: { type: Schema.Types.Mixed, default: undefined },
    ipAddress: { type: String, maxlength: 64, default: undefined },
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ action: 1, createdAt: -1 });
activityLogSchema.index({ entityType: 1, entityId: 1 }, { sparse: true });
// Keep one year of activity.
activityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });

export default mongoose.models.ActivityLog || mongoose.model("ActivityLog", activityLogSchema);
