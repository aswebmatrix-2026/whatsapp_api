import mongoose from "mongoose";

const { Schema } = mongoose;

export const MEDIA_RESOURCE_TYPES = ["image", "video", "raw"];
export const MEDIA_KINDS = ["image", "video", "audio", "document"];

const RESOURCE_TO_KIND = { image: "image", video: "video", raw: "document" };

/** Metadata about a file stored in Cloudinary. The file itself never lives in MongoDB. */
const mediaSchema = new Schema(
  {
    originalName: { type: String, required: true, trim: true, maxlength: 255 },
    // Editable label shown in the library. Defaults to the original file name.
    displayName: { type: String, trim: true, maxlength: 150 },
    cloudinaryPublicId: { type: String, required: true, trim: true, maxlength: 300 },
    secureUrl: { type: String, required: true, trim: true, match: [/^https:\/\/.+/, "Media URL must use https"] },
    resourceType: { type: String, enum: MEDIA_RESOURCE_TYPES, required: true },
    kind: { type: String, enum: MEDIA_KINDS },
    mimeType: { type: String, trim: true, lowercase: true, maxlength: 120 },
    format: { type: String, trim: true, lowercase: true, maxlength: 20 },
    bytes: { type: Number, required: true, min: 0 },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "Admin", default: null },
    uploadedAt: { type: Date, default: Date.now },
    // "deleting" blocks new campaigns from referencing the file while it is being removed.
    status: { type: String, enum: ["active", "deleting"], default: "active" },
    // Cached WhatsApp media id. Meta keeps uploaded media for about 30 days, so the id is refreshed when it expires.
    whatsapp: {
      mediaId: { type: String, default: undefined },
      uploadedAt: { type: Date, default: undefined },
      expiresAt: { type: Date, default: undefined },
    },
  },
  { timestamps: true },
);

mediaSchema.pre("validate", function fillDefaults() {
  if (!this.displayName) this.displayName = this.originalName;
  if (!this.kind) this.kind = RESOURCE_TO_KIND[this.resourceType];
});

mediaSchema.index({ cloudinaryPublicId: 1 }, { unique: true });
mediaSchema.index({ kind: 1, uploadedAt: -1 });
mediaSchema.index({ resourceType: 1, uploadedAt: -1 });
mediaSchema.index({ uploadedAt: -1 });
mediaSchema.index({ displayName: 1 });

export default mongoose.models.Media || mongoose.model("Media", mediaSchema);
