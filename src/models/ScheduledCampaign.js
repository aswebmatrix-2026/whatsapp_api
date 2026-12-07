import mongoose from "mongoose";

const { Schema } = mongoose;

export const SCHEDULE_STATUSES = ["pending", "processing", "completed", "cancelled", "failed"];

/**
 * One persistent job per scheduled campaign.
 *   pending     waiting for `scheduledFor` (a UTC instant). Editable.
 *   processing  a scheduler claimed it (lease below) and is moving the campaign to the sending queue.
 *   completed   the campaign was handed to the campaign worker.
 *   failed      could not be started (campaign changed, retries used up). `lastError` says why.
 *   cancelled   cancelled by an admin, or put on hold while the campaign is paused (`heldAt`).
 */
const scheduledCampaignSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: "Campaign", required: true },
    scheduledFor: { type: Date, required: true },
    // The timezone and wall-clock text the admin entered. For display only: `scheduledFor` is the truth.
    timezone: { type: String, default: "Asia/Kolkata", maxlength: 64 },
    scheduledLocal: { type: String, maxlength: 16, default: undefined },
    status: { type: String, enum: SCHEDULE_STATUSES, default: "pending" },
    lockedAt: { type: Date, default: null },
    // A claim is only valid until this time. A scheduler that dies leaves it behind and another one takes the job over.
    leaseUntil: { type: Date, default: null },
    // Retry policy: after a temporary failure the job is not claimed again before this time.
    nextAttemptAt: { type: Date, default: null },
    maxAttempts: { type: Number, default: 3, min: 1, max: 10 },
    completedAt: { type: Date, default: null },
    // Set while the campaign is paused before it started; resuming puts the job back to pending.
    heldAt: { type: Date, default: null },
    lockedBy: { type: String, maxlength: 100, default: undefined },
    attempts: { type: Number, default: 0, min: 0 },
    lastError: { type: String, maxlength: 500, default: undefined },
  },
  { timestamps: true },
);

scheduledCampaignSchema.index({ campaignId: 1 }, { unique: true });
scheduledCampaignSchema.index({ status: 1, scheduledFor: 1 });
scheduledCampaignSchema.index({ status: 1, leaseUntil: 1 });

export default mongoose.models.ScheduledCampaign || mongoose.model("ScheduledCampaign", scheduledCampaignSchema);
