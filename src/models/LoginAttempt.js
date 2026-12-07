import mongoose from "mongoose";

const { Schema } = mongoose;

/** Failed-login counters used for rate limiting. Keys are SHA-256 hashes, so no email or IP is stored. */
const loginAttemptSchema = new Schema(
  {
    key: { type: String, required: true },
    attempts: { type: Number, default: 0, min: 0 },
    windowEndsAt: { type: Date, required: true },
    lockedUntil: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

loginAttemptSchema.index({ key: 1 }, { unique: true });
loginAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.LoginAttempt || mongoose.model("LoginAttempt", loginAttemptSchema);
