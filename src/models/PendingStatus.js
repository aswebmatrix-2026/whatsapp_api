import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * A delivery status that arrived for a message id we do not know yet. This happens when WhatsApp's webhook is faster than
 * our own database write of the API response. It is applied as soon as the message id is stored, and deleted after 3 days.
 */
const pendingStatusSchema = new Schema(
  {
    messageId: { type: String, required: true, trim: true, maxlength: 200 },
    status: { type: String, enum: ["sent", "delivered", "read", "failed"], required: true },
    at: { type: Date, default: Date.now },
    errorCode: { type: String, maxlength: 50, default: undefined },
    errorMessage: { type: String, maxlength: 300, default: undefined },
    expireAt: { type: Date, default: () => new Date(Date.now() + 3 * 86_400_000) },
  },
  { timestamps: true },
);

pendingStatusSchema.index({ messageId: 1, status: 1 }, { unique: true });
pendingStatusSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.PendingStatus || mongoose.model("PendingStatus", pendingStatusSchema);
