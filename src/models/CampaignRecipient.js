import mongoose from "mongoose";
import { EXCLUDE_REASONS, RECIPIENT_STATUSES } from "../lib/campaigns/constants.js";

const { Schema } = mongoose;

export { RECIPIENT_STATUSES };

const campaignRecipientSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: "Campaign", required: true },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact", required: true },
    // Phone numbers that fail validation are still stored (as "excluded") so the admin can see why; hence no regex here.
    phoneNumber: { type: String, required: true, trim: true, maxlength: 40 },
    contactName: { type: String, trim: true, maxlength: 120, default: undefined },
    status: { type: String, enum: RECIPIENT_STATUSES, default: "pending" },
    excludedReason: { type: String, enum: EXCLUDE_REASONS, default: undefined },
    messageId: { type: String, trim: true, maxlength: 200, default: undefined },
    waId: { type: String, trim: true, maxlength: 40, default: undefined },
    // Identifies ONE send attempt. Only the worker holding the current token may submit or record the outcome (idempotency).
    sendToken: { type: String, maxlength: 64, default: undefined },
    lockedBy: { type: String, maxlength: 100, default: undefined },
    leaseUntil: { type: Date, default: undefined },
    // Set immediately BEFORE the request to Meta. If a worker dies after this, the outcome is unknown, never "safe to retry".
    submitStartedAt: { type: Date, default: null },
    submittedAt: { type: Date, default: null },
    // Retry backoff: the recipient is not claimed again before this time.
    nextAttemptAt: { type: Date, default: null },
    errorCategory: { type: String, trim: true, maxlength: 30, default: undefined },
    errorCode: { type: String, trim: true, maxlength: 50, default: undefined },
    errorMessage: { type: String, trim: true, maxlength: 500, default: undefined },
    attempts: { type: Number, default: 0, min: 0, max: 10 },
    sentAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    readAt: { type: Date, default: null },
    failedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// One row per contact per campaign: prevents sending the same campaign twice to one person.
campaignRecipientSchema.index({ campaignId: 1, contactId: 1 }, { unique: true });
campaignRecipientSchema.index({ campaignId: 1, status: 1 });
// Queue claim: oldest due recipient of one campaign.
campaignRecipientSchema.index({ campaignId: 1, status: 1, nextAttemptAt: 1, _id: 1 });
// Crash recovery: find "sending" rows whose lease has expired.
campaignRecipientSchema.index({ status: 1, leaseUntil: 1 }, { partialFilterExpression: { status: "sending" } });
// Rolling 24-hour count of accepted messages (messaging limit).
campaignRecipientSchema.index({ submittedAt: -1 }, { partialFilterExpression: { submittedAt: { $type: "date" } } });
campaignRecipientSchema.index({ messageId: 1 }, { sparse: true });
campaignRecipientSchema.index({ contactId: 1 });

export default mongoose.models.CampaignRecipient || mongoose.model("CampaignRecipient", campaignRecipientSchema);
