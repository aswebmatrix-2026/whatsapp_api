import mongoose from "mongoose";
import { PHONE_REGEX, COUNTRY_CODE_REGEX } from "../lib/utils/phone.js";

const { Schema } = mongoose;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const CONTACT_STATUSES = ["active", "inactive", "blocked", "unsubscribed", "archived"];
export const OPT_IN_SOURCES = ["manual", "import", "website", "whatsapp", "api", "other"];

const contactSchema = new Schema(
  {
    name: { type: String, required: [true, "Name is required"], trim: true, maxlength: 120 },
    // International format, digits only, no "+" (e.g. 919876543210). Unique across all contacts.
    phoneNumber: { type: String, required: [true, "Phone number is required"], trim: true, match: [PHONE_REGEX, "Phone number must be 8 to 15 digits including the country code"] },
    countryCode: { type: String, required: [true, "Country code is required"], trim: true, match: [COUNTRY_CODE_REGEX, "Country code must be 1 to 4 digits"] },
    city: { type: String, trim: true, maxlength: 80, default: undefined },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: undefined, validate: { validator: (v) => !v || EMAIL_REGEX.test(v), message: "Enter a valid email address" } },
    tags: {
      type: [{ type: String, trim: true, lowercase: true, maxlength: 40 }],
      validate: { validator: (v) => v.length <= 20, message: "A contact can have at most 20 tags" },
      default: [],
    },
    groups: { type: [{ type: Schema.Types.ObjectId, ref: "ContactGroup" }], default: [] },
    whatsappOptIn: { type: Boolean, default: false },
    optInSource: { type: String, enum: OPT_IN_SOURCES, default: undefined },
    optInAt: { type: Date, default: null },
    optOutAt: { type: Date, default: null },
    // Free-text proof of consent, e.g. "Ticked box on checkout form, order #1234".
    consentNote: { type: String, trim: true, maxlength: 300, default: undefined },
    // Last time THIS contact messaged us on WhatsApp. WhatsApp only allows free-form replies for 24 hours after it.
    lastInboundAt: { type: Date, default: null },
    status: { type: String, enum: CONTACT_STATUSES, default: "active" },
    customFields: {
      type: Map,
      of: String,
      default: undefined,
      validate: { validator: (v) => !v || v.size <= 20, message: "At most 20 custom fields are allowed" },
    },
    // True only for records created by `npm run seed:demo`. The dashboard flags these as demo data.
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: true, toObject: { flattenMaps: true }, toJSON: { flattenMaps: true } },
);

contactSchema.pre("validate", function normalise() {
  if (this.phoneNumber && this.countryCode && !this.phoneNumber.startsWith(this.countryCode)) {
    this.invalidate("phoneNumber", "Phone number must start with the country code");
  }
  if (this.whatsappOptIn) {
    // Consent is never assumed: whoever sets the opt-in must also say where the consent came from.
    if (!this.optInSource) this.invalidate("optInSource", "Consent source is required when opting a contact in");
    if (!this.optInAt) this.optInAt = new Date();
    if (this.optInAt.getTime() > Date.now() + 60_000) this.invalidate("optInAt", "Consent date cannot be in the future");
  }
  if (this.isModified("whatsappOptIn") && !this.whatsappOptIn && this.optInAt && !this.optOutAt) {
    this.optOutAt = new Date();
  }
});

// Unique phone number: the same WhatsApp number can only exist once.
contactSchema.index({ phoneNumber: 1 }, { unique: true });
contactSchema.index({ status: 1, createdAt: -1 });
contactSchema.index({ whatsappOptIn: 1, status: 1 });
contactSchema.index({ groups: 1 });
contactSchema.index({ tags: 1 });
contactSchema.index({ createdAt: -1 });
contactSchema.index({ email: 1 }, { sparse: true });
contactSchema.index({ isDemo: 1 }, { partialFilterExpression: { isDemo: true } });

export default mongoose.models.Contact || mongoose.model("Contact", contactSchema);
