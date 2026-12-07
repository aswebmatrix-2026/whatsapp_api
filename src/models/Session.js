import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Server-side session record. The cookie holds a signed token containing this document's _id,
 * so a session can be revoked instantly (logout, password change) by deleting the document.
 * MongoDB removes expired sessions automatically through the TTL index on `expiresAt`.
 */
const sessionSchema = new Schema(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "Admin", required: true, index: true },
    remember: { type: Boolean, default: false },
    expiresAt: { type: Date, required: true },
    userAgent: { type: String, maxlength: 300, default: "" },
    ipAddress: { type: String, maxlength: 64, default: "" },
  },
  { timestamps: true },
);

sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.Session || mongoose.model("Session", sessionSchema);
