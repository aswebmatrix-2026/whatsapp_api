import mongoose from "mongoose";

const { Schema } = mongoose;

export const CAMPAIGN_TYPES = ["marketing", "utility", "service"];
export const MESSAGE_TYPES = ["template", "text", "image", "video", "document"];
export const CAMPAIGN_STATUSES = ["draft", "scheduled", "queued", "running", "paused", "completed", "failed", "cancelled"];

const counter = { type: Number, default: 0, min: 0 };
const optionalInt = { type: Number, default: undefined };

/**
 * Counters are cumulative per campaign: sentCount >= deliveredCount >= readCount.
 * failedCount is separate (messages that never reached the handset).
 */
const campaignSchema = new Schema(
  {
    name: { type: String, required: [true, "Campaign name is required"], trim: true, minlength: 2, maxlength: 120 },
    description: { type: String, trim: true, maxlength: 500, default: "" },
    // Sent by the browser once per form so a double click cannot create two campaigns.
    clientToken: { type: String, trim: true, maxlength: 64, default: undefined },
    campaignType: { type: String, enum: CAMPAIGN_TYPES, default: "marketing" },
    messageType: { type: String, enum: MESSAGE_TYPES, required: [true, "Message type is required"] },
    templateId: { type: Schema.Types.ObjectId, ref: "MessageTemplate", default: null },
    messageContent: { type: String, trim: true, maxlength: 4096, default: "" },
    mediaId: { type: Schema.Types.ObjectId, ref: "Media", default: null },
    // For template campaigns: how template parameters are filled, and the media for an image/video/document header.
    templateConfig: {
      mapping: { type: Schema.Types.Mixed, default: undefined },
      headerMediaId: { type: Schema.Types.ObjectId, ref: "Media", default: undefined },
      couponCode: { type: String, trim: true, maxlength: 15, default: undefined },
    },
    language: { type: String, trim: true, maxlength: 12, default: undefined },
    targetGroups: { type: [{ type: Schema.Types.ObjectId, ref: "ContactGroup" }], default: [] },
    individualContacts: { type: [{ type: Schema.Types.ObjectId, ref: "Contact" }], default: [] },
    // Contacts the admin removed from this campaign even though a group or the individual list includes them.
    excludedContacts: { type: [{ type: Schema.Types.ObjectId, ref: "Contact" }], default: [] },
    // Per-campaign overrides. Empty = use the account defaults (see services/campaigns/campaignLimits.js).
    settings: { concurrency: optionalInt, pacingMs: optionalInt, maxAttempts: optionalInt },
    status: { type: String, enum: CAMPAIGN_STATUSES, default: "draft" },
    totalRecipients: counter,
    queuedCount: counter,
    sentCount: counter,
    deliveredCount: counter,
    readCount: counter,
    failedCount: counter,
    // Cumulative like sentCount: accepted by the API (submitted + sent + delivered + read).
    submittedCount: counter,
    eligibleCount: counter,
    excludedCount: counter,
    cancelledCount: counter,
    unconfirmedCount: counter,
    // What the admin confirmed (snapshot at the moment of confirmation).
    audience: {
      confirmedEligible: { type: Number, default: undefined },
      invalid: { type: Number, default: undefined },
      excluded: { type: Number, default: undefined },
      duplicates: { type: Number, default: undefined },
      removed: { type: Number, default: undefined },
    },
    confirmedAt: { type: Date, default: null },
    confirmedBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    launchLockAt: { type: Date, default: null },
    // Only one worker runs a campaign at a time. The lease is renewed while it works and expires if the worker dies.
    runner: { workerId: { type: String, default: undefined }, leaseUntil: { type: Date, default: undefined } },
    // Why sending is waiting (rate limit, daily messaging limit, retry backoff) and until when.
    throttle: { reason: { type: String, maxlength: 200, default: undefined }, until: { type: Date, default: undefined }, currentPacingMs: { type: Number, default: undefined } },
    pauseReason: { type: String, maxlength: 300, default: undefined },
    lastError: { type: String, maxlength: 300, default: undefined },
    scheduledAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: true },
);

campaignSchema.pre("validate", function checkContent() {
  if (this.messageType === "template" && !this.templateId) this.invalidate("templateId", "Choose a template for a template campaign");
  if (this.messageType === "text" && !this.messageContent) this.invalidate("messageContent", "Message content is required for a text campaign");
  if (["image", "video", "document"].includes(this.messageType) && !this.mediaId) this.invalidate("mediaId", `Attach a ${this.messageType} file`);
  if (this.status === "scheduled" && !this.scheduledAt) this.invalidate("scheduledAt", "Scheduled campaigns need a send time");
  if (this.deliveredCount > this.sentCount) this.invalidate("deliveredCount", "Delivered count cannot exceed sent count");
  if (this.readCount > this.deliveredCount) this.invalidate("readCount", "Read count cannot exceed delivered count");
});

campaignSchema.index({ status: 1, createdAt: -1 });
campaignSchema.index({ status: 1, scheduledAt: 1 });
campaignSchema.index({ createdAt: -1 });
campaignSchema.index({ status: 1, "runner.leaseUntil": 1 });
campaignSchema.index({ clientToken: 1 }, { unique: true, sparse: true });
campaignSchema.index({ targetGroups: 1 });
campaignSchema.index({ templateId: 1 }, { sparse: true });
campaignSchema.index({ mediaId: 1 }, { sparse: true });
campaignSchema.index({ isDemo: 1 }, { partialFilterExpression: { isDemo: true } });

export default mongoose.models.Campaign || mongoose.model("Campaign", campaignSchema);
