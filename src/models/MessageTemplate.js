import mongoose from "mongoose";

const { Schema } = mongoose;

export const TEMPLATE_CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"];
export const TEMPLATE_STATUSES = ["draft", "pending", "approved", "rejected", "paused", "disabled"];

const messageTemplateSchema = new Schema(
  {
    name: { type: String, required: [true, "Template name is required"], trim: true, minlength: 2, maxlength: 120 },
    // Meta only allows lowercase letters, numbers and underscores.
    metaTemplateName: {
      type: String,
      required: [true, "Meta template name is required"],
      trim: true,
      maxlength: 512,
      match: [/^[a-z0-9_]+$/, "Use lowercase letters, numbers and underscores only"],
    },
    language: { type: String, default: "en", trim: true, match: [/^[a-z]{2,3}(_[A-Z]{2})?$/, "Use a language code like en or en_US"] },
    category: { type: String, enum: TEMPLATE_CATEGORIES, default: "MARKETING" },
    components: { type: [Schema.Types.Mixed], default: [] },
    status: { type: String, enum: TEMPLATE_STATUSES, default: "draft" },
    metaTemplateId: { type: String, trim: true, default: undefined },
    parameterFormat: { type: String, enum: ["POSITIONAL", "NAMED"], default: "POSITIONAL" },
    rejectedReason: { type: String, trim: true, maxlength: 300, default: undefined },
    lastSyncedAt: { type: Date, default: null },
    // "local" = prepared in this app (never approved until Meta says so). "meta" = created in / synced from Meta.
    origin: { type: String, enum: ["local", "meta"], default: "meta" },
    // The builder form values of a local template, so it can be edited before submission.
    builder: { type: Schema.Types.Mixed, default: undefined },
    submittedAt: { type: Date, default: null },
    submissionError: { type: String, trim: true, maxlength: 400, default: undefined },
  },
  { timestamps: true },
);

messageTemplateSchema.index({ metaTemplateName: 1, language: 1 }, { unique: true });
messageTemplateSchema.index({ status: 1, createdAt: -1 });
messageTemplateSchema.index({ updatedAt: -1 });
messageTemplateSchema.index({ language: 1, status: 1 });
messageTemplateSchema.index({ metaTemplateId: 1 }, { unique: true, sparse: true });

export default mongoose.models.MessageTemplate || mongoose.model("MessageTemplate", messageTemplateSchema);
