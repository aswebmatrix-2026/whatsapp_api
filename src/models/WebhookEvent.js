import mongoose from "mongoose";

const { Schema } = mongoose;

const RETENTION_DAYS = 90;

/** Raw webhook payloads received from WhatsApp. Stored first, processed afterwards, so nothing is lost. */
const webhookEventSchema = new Schema(
  {
    source: { type: String, enum: ["whatsapp"], default: "whatsapp" },
    eventType: { type: String, required: true, trim: true, maxlength: 80 },
    // Used to ignore duplicate deliveries of the same webhook.
    eventKey: { type: String, trim: true, maxlength: 300, default: undefined },
    payload: { type: Schema.Types.Mixed, required: true },
    signatureValid: { type: Boolean, default: false },
    // Summary of what the delivery contains, one entry per status or message. Never holds message text or names.
    items: { type: [Schema.Types.Mixed], default: [] },
    // processed=true means finished: either applied, or given up after MAX_ATTEMPTS (then processingError is set).
    processed: { type: Boolean, default: false },
    processedAt: { type: Date, default: null },
    processingError: { type: String, maxlength: 500, default: undefined },
    attempts: { type: Number, default: 0, min: 0 },
    // Set while a worker holds this delivery. Stale claims (crashed workers) can be taken over after a short wait.
    processingStartedAt: { type: Date, default: null },
    receivedAt: { type: Date, default: Date.now },
    expireAt: { type: Date, default: () => new Date(Date.now() + RETENTION_DAYS * 86_400_000) },
  },
  { timestamps: true },
);

webhookEventSchema.index({ eventKey: 1 }, { unique: true, sparse: true });
webhookEventSchema.index({ processed: 1, receivedAt: 1 });
webhookEventSchema.index({ receivedAt: -1 });
webhookEventSchema.index({ eventType: 1, receivedAt: -1 });
webhookEventSchema.index({ "items.phoneNumber": 1 }, { sparse: true });
webhookEventSchema.index({ "items.messageId": 1 }, { sparse: true });
webhookEventSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.WebhookEvent || mongoose.model("WebhookEvent", webhookEventSchema);
