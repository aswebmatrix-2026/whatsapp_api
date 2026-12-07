import mongoose from "mongoose";
import { PHONE_REGEX } from "../lib/utils/phone.js";

const { Schema } = mongoose;

export const UNSUBSCRIBE_SOURCES = ["manual", "whatsapp_reply", "link", "import", "api"];

const unsubscribeSchema = new Schema(
  {
    phoneNumber: { type: String, required: true, match: PHONE_REGEX },
    contactId: { type: Schema.Types.ObjectId, ref: "Contact", default: null },
    campaignId: { type: Schema.Types.ObjectId, ref: "Campaign", default: null },
    source: { type: String, enum: UNSUBSCRIBE_SOURCES, default: "manual" },
    reason: { type: String, trim: true, maxlength: 300, default: undefined },
    unsubscribedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// A number appears once. The sender must check this list before every campaign.
unsubscribeSchema.index({ phoneNumber: 1 }, { unique: true });
unsubscribeSchema.index({ unsubscribedAt: -1 });
unsubscribeSchema.index({ contactId: 1 }, { sparse: true });

export default mongoose.models.Unsubscribe || mongoose.model("Unsubscribe", unsubscribeSchema);
