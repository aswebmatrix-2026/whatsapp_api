import mongoose from "mongoose";
import { PHONE_REGEX } from "../lib/utils/phone.js";

const { Schema } = mongoose;

export const MESSAGE_DIRECTIONS = ["outbound", "inbound"];
// "queued" = accepted by the API (single test sends, Phase 7). "submitted" = accepted by the API (campaign sends). Neither is a delivery confirmation.
export const MESSAGE_LOG_STATUSES = ["queued", "submitted", "sent", "delivered", "read", "failed", "received"];

/**
 * One document per message. For outbound messages `status` moves forward
 * (queued -> sent -> delivered -> read, or failed). `timestamp` is when the message was created.
 */
const messageLogSchema = new Schema(
  {
    campaignId: { type: Schema.Types.ObjectId, ref: "Campaign", default: null },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact", default: null },
    phoneNumber: { type: String, required: true, match: PHONE_REGEX },
    direction: { type: String, enum: MESSAGE_DIRECTIONS, required: true },
    messageType: { type: String, enum: ["template", "text", "image", "video", "document", "audio", "interactive", "other"], default: "text" },
    messageId: { type: String, trim: true, maxlength: 200, default: undefined },
    status: { type: String, enum: MESSAGE_LOG_STATUSES, required: true },
    errorCode: { type: String, trim: true, maxlength: 50, default: undefined },
    // Safe, short description of a failure. Never contains tokens or full API responses.
    errorMessage: { type: String, trim: true, maxlength: 300, default: undefined },
    timestamp: { type: Date, default: Date.now },
    // Inbound only (Phase 11). Text, captions and button titles, limited to 4096 characters. Visible to admins only.
    content: { type: String, maxlength: 4096, default: undefined },
    // Meta type exactly as received (e.g. "sticker", "location"), kept for debugging. messageType is the mapped value.
    rawType: { type: String, trim: true, maxlength: 40, default: undefined },
    // Message this one replies to or quotes (Meta "context").
    contextMessageId: { type: String, trim: true, maxlength: 200, default: undefined },
    // Media metadata only. The file itself is not downloaded.
    media: {
      type: new Schema(
        { mediaId: { type: String, trim: true, maxlength: 200 }, mimeType: { type: String, trim: true, maxlength: 100 }, filename: { type: String, trim: true, maxlength: 200 } },
        { _id: false },
      ),
      default: undefined,
    },
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: true },
);

messageLogSchema.pre("validate", function checkDirection() {
  if (this.direction === "outbound" && this.status === "received") this.invalidate("status", "An outbound message cannot have status received");
  if (this.direction === "inbound" && this.status !== "received") this.invalidate("status", "An inbound message must have status received");
});

messageLogSchema.index({ timestamp: -1 });
messageLogSchema.index({ direction: 1, timestamp: -1, status: 1 });
messageLogSchema.index({ campaignId: 1, timestamp: -1 }, { sparse: true });
messageLogSchema.index({ phoneNumber: 1, timestamp: -1 });
messageLogSchema.index({ contactId: 1 }, { sparse: true });
// WhatsApp message ids (wamid...) are unique per message.
messageLogSchema.index({ messageId: 1 }, { unique: true, sparse: true });
messageLogSchema.index({ isDemo: 1 }, { partialFilterExpression: { isDemo: true } });

export default mongoose.models.MessageLog || mongoose.model("MessageLog", messageLogSchema);
