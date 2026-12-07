import mongoose from "mongoose";

const { Schema } = mongoose;

export const IMPORT_STATUSES = ["uploaded", "mapped", "validated", "importing", "completed", "failed", "cancelled"];
const RETENTION_DAYS = 7;
const num = { type: Number, default: 0, min: 0 };

/** One CSV/XLSX import. Parsed rows live in ImportRow so a big file never hits MongoDB's 16 MB document limit. */
const importJobSchema = new Schema(
  {
    adminId: { type: Schema.Types.ObjectId, ref: "Admin", required: true },
    fileName: { type: String, required: true, maxlength: 255 },
    fileType: { type: String, enum: ["csv", "xlsx"], required: true },
    fileBytes: { type: Number, min: 0, default: 0 },
    status: { type: String, enum: IMPORT_STATUSES, default: "uploaded" },
    headers: { type: [String], default: [] },
    totalRows: num,
    mapping: { type: [new Schema({ column: Number, target: String }, { _id: false })], default: [] },
    options: {
      defaultCountryCode: { type: String, default: "91" },
      duplicateHandling: { type: String, enum: ["skip", "update"], default: "skip" },
      groupIds: { type: [Schema.Types.ObjectId], default: [] },
      tags: { type: [String], default: [] },
      fallbackName: { type: String, default: undefined },
      consentConfirmed: { type: Boolean, default: false },
      consentSource: { type: String, default: "import" },
      consentDate: { type: Date, default: null },
    },
    summary: { valid: num, invalid: num, duplicatesInFile: num, existing: num, suppressed: num },
    progress: { processed: num, created: num, updated: num, skipped: num, failed: num },
    lockUntil: { type: Date, default: null },
    validatedAt: Date,
    startedAt: Date,
    completedAt: Date,
    expiresAt: { type: Date, default: () => new Date(Date.now() + RETENTION_DAYS * 86_400_000) },
  },
  { timestamps: true },
);

importJobSchema.index({ adminId: 1, createdAt: -1 });
importJobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.ImportJob || mongoose.model("ImportJob", importJobSchema);
