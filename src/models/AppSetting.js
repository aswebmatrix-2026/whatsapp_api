import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Key/value settings. Secrets (for example the Meta access token) are NEVER stored in `value`.
 * They are encrypted with AES-256-GCM (see lib/security/encryption.js) and stored in `secret`.
 */
const secretSchema = new Schema(
  {
    keyVersion: { type: Number, required: true },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    ciphertext: { type: String, required: true },
    last4: { type: String, maxlength: 4 }, // lets the UI show "••••abcd" without decrypting
  },
  { _id: false },
);

const appSettingSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 100, match: [/^[a-z0-9_.-]+$/, "Use lowercase letters, numbers, dots, dashes or underscores"] },
    value: { type: Schema.Types.Mixed, default: undefined },
    isSecret: { type: Boolean, default: false },
    secret: { type: secretSchema, default: undefined, select: false },
    updatedBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
  },
  { timestamps: true },
);

appSettingSchema.pre("validate", function checkSecret() {
  if (this.isSecret && this.value !== undefined) this.invalidate("value", "Secret settings must not store a plain value");
});

appSettingSchema.index({ key: 1 }, { unique: true });

export default mongoose.models.AppSetting || mongoose.model("AppSetting", appSettingSchema);
