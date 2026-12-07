import mongoose from "mongoose";

const { Schema } = mongoose;

export const IMPORT_ROW_STATUSES = ["pending", "valid", "invalid", "duplicate_in_file", "existing", "suppressed"];

const importRowSchema = new Schema(
  {
    jobId: { type: Schema.Types.ObjectId, ref: "ImportJob", required: true },
    index: { type: Number, required: true }, // spreadsheet row number, header = 1
    cells: { type: [String], default: [] },
    status: { type: String, enum: IMPORT_ROW_STATUSES, default: "pending" },
    problems: { type: [String], default: [] },
    normalized: { type: Schema.Types.Mixed, default: undefined },
    existingContactId: { type: Schema.Types.ObjectId, default: undefined },
    outcome: { type: String, enum: ["created", "updated", "skipped", "failed"], default: undefined },
    outcomeError: { type: String, maxlength: 300, default: undefined },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 7 * 86_400_000) },
  },
  { timestamps: false },
);

importRowSchema.index({ jobId: 1, index: 1 }, { unique: true });
importRowSchema.index({ jobId: 1, status: 1, index: 1 });
importRowSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.ImportRow || mongoose.model("ImportRow", importRowSchema);
