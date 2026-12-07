import mongoose from "mongoose";

const { Schema } = mongoose;

const contactGroupSchema = new Schema(
  {
    name: { type: String, required: [true, "Group name is required"], trim: true, minlength: 1, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 300, default: "" },
    // Denormalised for fast lists. Kept in sync by groupService / contactService.
    contactCount: { type: Number, default: 0, min: 0 },
    isDemo: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// Case-insensitive unique name ("VIP" and "vip" are the same group).
contactGroupSchema.index({ name: 1 }, { unique: true, collation: { locale: "en", strength: 2 } });
contactGroupSchema.index({ createdAt: -1 });

export default mongoose.models.ContactGroup || mongoose.model("ContactGroup", contactGroupSchema);
