import Papa from "papaparse";
import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate } from "../lib/db/paginate.js";
import { AppError, badRequest, conflict, notFound } from "../lib/errors.js";
import { normalizePhoneSmart } from "../lib/utils/phone.js";
import { CUSTOM_KEY_REGEX } from "../lib/personalization.js";
import { detectImportType, parseSpreadsheet, IMPORT_LIMITS } from "../lib/import/parseSpreadsheet.js";
import { ActivityLog, Contact, ContactGroup, ImportJob, ImportRow, Unsubscribe } from "../models/index.js";
import { recountGroups } from "./groupService.js";
import { logActivity } from "./activityService.js";

export const IMPORT_TARGETS = ["name", "phoneNumber", "countryCode", "email", "city", "tags", "optIn", "optInDate"];
const OPT_IN_SOURCES = ["manual", "import", "website", "whatsapp", "api", "other"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BATCH = 1000;

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid import ID");
};

// ---------------------------------------------------------------------------
// Column mapping
// ---------------------------------------------------------------------------
const HEADER_HINTS = {
  phoneNumber: ["phone", "phonenumber", "mobile", "mobilenumber", "mobileno", "phoneno", "whatsapp", "whatsappnumber", "contactnumber", "cell", "cellphone", "telephone", "tel", "number"],
  countryCode: ["countrycode", "cc", "dialcode", "isd", "isdcode"],
  name: ["name", "fullname", "customer", "customername", "client", "clientname", "contact", "contactname", "person"],
  email: ["email", "emailaddress", "emailid", "mail"],
  city: ["city", "town"],
  tags: ["tags", "tag", "labels"],
  optIn: ["optin", "optedin", "whatsappoptin", "whatsappconsent", "consent", "subscribed"],
  optInDate: ["optindate", "consentdate", "consentedat", "optedinat", "subscribeddate"],
};

export function suggestMapping(headers) {
  const used = new Set();
  const mapping = [];
  headers.forEach((header, column) => {
    const key = String(header).toLowerCase().replace(/[^a-z0-9]/g, "");
    const target = Object.keys(HEADER_HINTS).find((t) => !used.has(t) && HEADER_HINTS[t].includes(key));
    if (target) {
      used.add(target);
      mapping.push({ column, target });
    }
  });
  return mapping;
}

const customKeyFromHeader = (header) => String(header).trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "f_$1").slice(0, 40);

function validateMapping(mapping, columnCount) {
  if (!Array.isArray(mapping) || mapping.length === 0) throw badRequest("Map at least the phone number column");
  const seenTargets = new Set();
  const seenColumns = new Set();
  const clean = mapping.map((entry) => {
    const column = Number(entry?.column);
    const target = String(entry?.target || "");
    if (!Number.isInteger(column) || column < 0 || column >= columnCount) throw badRequest("Mapping refers to a column that does not exist");
    if (seenColumns.has(column)) throw badRequest("A column can only be mapped once");
    seenColumns.add(column);
    if (target.startsWith("custom:")) {
      const key = target.slice(7);
      if (!CUSTOM_KEY_REGEX.test(key)) throw badRequest(`"${key}" is not a valid custom field name. Use letters, numbers and underscores, starting with a letter`);
      if (seenTargets.has(target)) throw badRequest(`Custom field "${key}" is mapped twice`);
      if (["name", "phoneNumber", "email", "city"].includes(key)) throw badRequest(`"${key}" is a built-in field. Map the column to it directly`);
    } else {
      if (!IMPORT_TARGETS.includes(target)) throw badRequest(`Unknown field "${target}"`);
      if (seenTargets.has(target)) throw badRequest(`"${target}" is mapped to more than one column`);
    }
    seenTargets.add(target);
    return { column, target };
  });
  if (!seenTargets.has("phoneNumber")) throw badRequest("The phone number column must be mapped", { mapping: "Phone number is required" });
  return clean;
}

async function validateOptions(options = {}, mapping) {
  const out = {
    defaultCountryCode: String(options.defaultCountryCode ?? process.env.DEFAULT_COUNTRY_CODE ?? "91").replace(/\D/g, ""),
    duplicateHandling: options.duplicateHandling === "update" ? "update" : "skip",
    groupIds: [],
    tags: [],
    fallbackName: undefined,
    consentConfirmed: options.consentConfirmed === true,
    consentSource: options.consentSource ?? "import",
    consentDate: null,
  };
  if (!/^[1-9]\d{0,3}$/.test(out.defaultCountryCode)) throw badRequest("Default country code must be 1 to 4 digits");
  if (!OPT_IN_SOURCES.includes(out.consentSource)) throw badRequest("Unknown consent source");
  if (options.consentDate) {
    out.consentDate = new Date(options.consentDate);
    if (Number.isNaN(out.consentDate.getTime()) || out.consentDate.getTime() > Date.now() + 60_000) throw badRequest("Consent date must be a valid date that is not in the future");
  }
  if (Array.isArray(options.groupIds) && options.groupIds.length) {
    options.groupIds.forEach((id) => {
      if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid group ID");
    });
    const unique = [...new Set(options.groupIds.map(String))];
    if ((await ContactGroup.countDocuments({ _id: { $in: unique } })) !== unique.length) throw badRequest("One or more groups do not exist");
    out.groupIds = unique;
  }
  if (Array.isArray(options.tags)) out.tags = [...new Set(options.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 10).map((t) => t.slice(0, 40));
  if (typeof options.fallbackName === "string" && options.fallbackName.trim()) out.fallbackName = options.fallbackName.trim().slice(0, 120);

  // Consent is NEVER inferred. Importing an opt-in column needs an explicit admin confirmation.
  if (mapping.some((m) => m.target === "optIn" || m.target === "optInDate") && !out.consentConfirmed) {
    throw badRequest("To import opt-in values you must confirm that you hold consent records for these contacts", { consentConfirmed: "Confirmation is required" });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Row -> contact data
// ---------------------------------------------------------------------------
function parseDateLoose(value) {
  const text = String(value).trim();
  let match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/);
  let y, m, d;
  if (match) [, y, m, d] = match;
  else if ((match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [, d, m, y] = match; // dd/mm/yyyy (India)
  else return null;
  const date = new Date(Date.UTC(+y, +m - 1, +d));
  return date.getUTCFullYear() === +y && date.getUTCMonth() === +m - 1 && date.getUTCDate() === +d ? date : null;
}

const YES = new Set(["yes", "y", "true", "1", "opted in", "opt-in", "optin", "subscribed", "agreed"]);
const NO = new Set(["no", "n", "false", "0", "opted out", "opt-out", "optout", "unsubscribed"]);

function buildRecord(cells, mapping, options) {
  const errors = [];
  const record = { customFields: {} };
  const get = (target) => {
    const entry = mapping.find((m) => m.target === target);
    return entry ? String(cells[entry.column] ?? "").trim() : "";
  };

  const rawPhone = get("phoneNumber");
  const ccColumn = get("countryCode");
  try {
    const explicit = Boolean(ccColumn);
    Object.assign(record, normalizePhoneSmart(rawPhone, explicit ? ccColumn : options.defaultCountryCode, { explicitCountryCode: explicit }));
  } catch (error) {
    errors.push(error.message);
  }

  const name = get("name") || options.fallbackName || "";
  if (!name) errors.push("Name is required");
  else if (name.length > 120) errors.push("Name is longer than 120 characters");
  else record.name = name;

  const email = get("email").toLowerCase();
  if (email) {
    if (!EMAIL.test(email) || email.length > 254) errors.push("Email address is not valid");
    else record.email = email;
  }
  const city = get("city");
  if (city) {
    if (city.length > 80) errors.push("City is longer than 80 characters");
    else record.city = city;
  }
  const tags = get("tags");
  record.tags = [...new Set([...tags.split(/[;,|]/).map((t) => t.trim().toLowerCase()).filter(Boolean), ...options.tags])].map((t) => t.slice(0, 40)).slice(0, 20);

  const optIn = get("optIn").toLowerCase();
  if (optIn) {
    if (YES.has(optIn)) record.optIn = true;
    else if (NO.has(optIn)) record.optIn = false;
    else errors.push(`Opt-in value "${get("optIn")}" is not recognised. Use yes/no`);
  }
  const optInDate = get("optInDate");
  if (optInDate) {
    const parsed = parseDateLoose(optInDate);
    if (!parsed) errors.push("Consent date must look like 2026-03-15 or 15/03/2026");
    else if (parsed.getTime() > Date.now() + 86_400_000) errors.push("Consent date is in the future");
    else record.optInAt = parsed;
  }

  for (const entry of mapping.filter((m) => m.target.startsWith("custom:"))) {
    const value = String(cells[entry.column] ?? "").trim();
    if (value) record.customFields[entry.target.slice(7)] = value.slice(0, 200);
  }
  if (Object.keys(record.customFields).length > 20) errors.push("More than 20 custom fields");
  return { record, errors };
}

// ---------------------------------------------------------------------------
// Job lifecycle
// ---------------------------------------------------------------------------
async function loadJob(id, adminId) {
  assertId(id);
  await connectDB();
  const job = await ImportJob.findById(id);
  if (!job || String(job.adminId) !== String(adminId)) throw notFound("Import");
  return job;
}

export const serializeJob = (job) => ({
  id: String(job._id),
  fileName: job.fileName,
  fileType: job.fileType,
  fileBytes: job.fileBytes,
  status: job.status,
  headers: job.headers,
  totalRows: job.totalRows,
  mapping: job.mapping.map((m) => ({ column: m.column, target: m.target })),
  options: { ...job.options.toObject?.() ?? job.options, groupIds: (job.options.groupIds || []).map(String) },
  summary: job.summary?.toObject?.() ?? job.summary,
  progress: job.progress?.toObject?.() ?? job.progress,
  createdAt: job.createdAt,
  validatedAt: job.validatedAt,
  completedAt: job.completedAt,
});

export async function createImport({ buffer, fileName, adminId }) {
  const safeName = String(fileName || "upload").replace(/[\\/\u0000-\u001f]/g, "_").slice(-200);
  const fileType = detectImportType(safeName, buffer);
  const { headers, rows } = await parseSpreadsheet(buffer, fileType);
  await connectDB();

  const job = await ImportJob.create({ adminId, fileName: safeName, fileType, fileBytes: buffer.length, headers, totalRows: rows.length, mapping: suggestMapping(headers), options: { defaultCountryCode: process.env.DEFAULT_COUNTRY_CODE ?? "91" } });
  for (let i = 0; i < rows.length; i += BATCH) {
    await ImportRow.insertMany(rows.slice(i, i + BATCH).map((r) => ({ jobId: job._id, index: r.index, cells: r.cells })), { ordered: true });
  }
  const sample = rows.slice(0, 5).map((r) => r.cells);
  return { job: serializeJob(job), sample, limits: { maxRows: IMPORT_LIMITS.maxRows, maxMb: IMPORT_LIMITS.maxBytes / 1024 / 1024 } };
}

export async function getImport(id, adminId) {
  const job = await loadJob(id, adminId);
  const sample = (await ImportRow.find({ jobId: job._id }).sort({ index: 1 }).limit(5).select("cells").lean()).map((r) => r.cells);
  return { job: serializeJob(job), sample };
}

export async function listImports(adminId, limit = 10) {
  await connectDB();
  const jobs = await ImportJob.find({ adminId }).sort({ createdAt: -1 }).limit(limit);
  return jobs.map(serializeJob);
}

export async function saveMapping(id, adminId, { mapping, options } = {}) {
  const job = await loadJob(id, adminId);
  if (["importing", "completed"].includes(job.status)) throw conflict("This import has already started");
  const clean = validateMapping(mapping, job.headers.length);
  const cleanOptions = await validateOptions(options, clean);
  job.mapping = clean;
  job.options = cleanOptions;
  job.status = "mapped";
  job.summary = { valid: 0, invalid: 0, duplicatesInFile: 0, existing: 0, suppressed: 0 };
  job.progress = { processed: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
  await job.save();
  await ImportRow.updateMany({ jobId: job._id }, { $set: { status: "pending", problems: [] }, $unset: { normalized: 1, existingContactId: 1, outcome: 1, outcomeError: 1 } });
  return serializeJob(job);
}

/** Dry run: normalises every row and flags invalid rows, duplicates in the file, existing contacts and suppressed numbers. */
export async function validateImport(id, adminId) {
  const job = await loadJob(id, adminId);
  if (!["mapped", "validated"].includes(job.status)) throw conflict(job.status === "uploaded" ? "Map the columns first" : "This import can no longer be validated");

  const rows = await ImportRow.find({ jobId: job._id }).sort({ index: 1 }).lean();
  const options = { ...job.options.toObject(), groupIds: job.options.groupIds.map(String) };
  const mapping = job.mapping.map((m) => ({ column: m.column, target: m.target }));

  const results = new Map();
  const firstSeen = new Map();
  for (const row of rows) {
    const { record, errors } = buildRecord(row.cells, mapping, options);
    if (errors.length) results.set(row.index, { status: "invalid", errors });
    else if (firstSeen.has(record.phoneNumber)) results.set(row.index, { status: "duplicate_in_file", errors: [`Same number as row ${firstSeen.get(record.phoneNumber)}`], normalized: record });
    else {
      firstSeen.set(record.phoneNumber, row.index);
      results.set(row.index, { status: "valid", errors: [], normalized: record });
    }
  }

  const phones = [...firstSeen.keys()];
  const existingByPhone = new Map();
  const suppressed = new Set();
  for (let i = 0; i < phones.length; i += BATCH) {
    const chunk = phones.slice(i, i + BATCH);
    (await Contact.find({ phoneNumber: { $in: chunk } }).select("_id phoneNumber status").lean()).forEach((c) => existingByPhone.set(c.phoneNumber, c));
    (await Unsubscribe.find({ phoneNumber: { $in: chunk } }).select("phoneNumber").lean()).forEach((u) => suppressed.add(u.phoneNumber));
  }

  const summary = { valid: 0, invalid: 0, duplicatesInFile: 0, existing: 0, suppressed: 0 };
  const ops = [];
  for (const row of rows) {
    const result = results.get(row.index);
    if (result.status === "valid") {
      const phone = result.normalized.phoneNumber;
      if (suppressed.has(phone)) {
        result.status = "suppressed";
        result.errors = ["On the suppression list (opted out). Never imported"];
      } else if (existingByPhone.has(phone)) {
        result.status = "existing";
        result.existingContactId = existingByPhone.get(phone)._id;
      }
    }
    if (result.status === "valid") summary.valid += 1;
    else if (result.status === "invalid") summary.invalid += 1;
    else if (result.status === "duplicate_in_file") summary.duplicatesInFile += 1;
    else if (result.status === "existing") summary.existing += 1;
    else if (result.status === "suppressed") summary.suppressed += 1;
    ops.push({ updateOne: { filter: { _id: row._id }, update: { $set: { status: result.status, problems: result.errors, normalized: result.normalized, existingContactId: result.existingContactId }, $unset: { outcome: 1, outcomeError: 1 } } } });
  }
  for (let i = 0; i < ops.length; i += BATCH) await ImportRow.bulkWrite(ops.slice(i, i + BATCH), { ordered: false });

  job.summary = summary;
  job.status = "validated";
  job.validatedAt = new Date();
  job.progress = { processed: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
  await job.save();
  return { job: serializeJob(job), willCreate: summary.valid, willUpdate: options.duplicateHandling === "update" ? summary.existing : 0, willSkip: summary.invalid + summary.duplicatesInFile + summary.suppressed + (options.duplicateHandling === "update" ? 0 : summary.existing) };
}

export async function listRows(id, adminId, { status, page, limit } = {}) {
  const job = await loadJob(id, adminId);
  const filter = { jobId: job._id };
  if (status) filter.status = status;
  return paginate(ImportRow, filter, { page, limit: Math.min(limit || 25, 100), sort: { index: 1 }, select: "index cells status problems normalized outcome outcomeError" });
}

// ---------------------------------------------------------------------------
// Running the import in small batches (the browser calls /run repeatedly to show progress)
// ---------------------------------------------------------------------------
function contactDocFromRow(row, job) {
  const rec = row.normalized;
  const doc = {
    name: rec.name, phoneNumber: rec.phoneNumber, countryCode: rec.countryCode, email: rec.email, city: rec.city, tags: rec.tags,
    groups: job.options.groupIds, status: "active", whatsappOptIn: false, consentNote: undefined,
  };
  if (Object.keys(rec.customFields || {}).length) doc.customFields = rec.customFields;
  if (rec.optIn === true && job.options.consentConfirmed) {
    Object.assign(doc, { whatsappOptIn: true, optInSource: job.options.consentSource, optInAt: rec.optInAt ?? job.options.consentDate ?? new Date(), consentNote: `Consent confirmed by admin during import of ${job.fileName}` });
  }
  return doc;
}

async function updateExisting(row, job) {
  const rec = row.normalized;
  const contact = await Contact.findById(row.existingContactId);
  if (!contact) return { outcome: "failed", error: "Contact no longer exists" };
  if (["archived", "blocked", "unsubscribed"].includes(contact.status)) return { outcome: "skipped", error: `Contact is ${contact.status}` };

  for (const field of ["name", "email", "city"]) if (rec[field]) contact[field] = rec[field];
  if (rec.tags?.length) contact.tags = [...new Set([...contact.tags, ...rec.tags])].slice(0, 20);
  if (job.options.groupIds.length) contact.groups = [...new Set([...contact.groups.map(String), ...job.options.groupIds])];
  if (Object.keys(rec.customFields || {}).length) for (const [k, v] of Object.entries(rec.customFields)) contact.customFields = Object.assign(Object.fromEntries(contact.customFields || []), { [k]: v });
  // Consent can only move from "not set" to "opted in", with the admin's confirmation. It never overrides an opt-out.
  if (rec.optIn === true && job.options.consentConfirmed && !contact.whatsappOptIn && !contact.optOutAt) {
    Object.assign(contact, { whatsappOptIn: true, optInSource: job.options.consentSource, optInAt: rec.optInAt ?? job.options.consentDate ?? new Date(), consentNote: `Consent confirmed by admin during import of ${job.fileName}` });
  }
  await contact.save();
  return { outcome: "updated" };
}

export async function runImport(id, adminId, { limit = 200 } = {}) {
  const job0 = await loadJob(id, adminId);
  if (!["validated", "importing"].includes(job0.status)) throw conflict(job0.status === "completed" ? "This import is already finished" : "Validate the import before running it");
  const batchSize = Math.min(500, Math.max(1, Number(limit) || 200));

  const now = new Date();
  const job = await ImportJob.findOneAndUpdate(
    { _id: id, status: { $in: ["validated", "importing"] }, $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] },
    { $set: { status: "importing", lockUntil: new Date(now.getTime() + 60_000), startedAt: job0.startedAt ?? now } },
    { returnDocument: "after" },
  );
  if (!job) throw conflict("This import is already running");

  try {
    const rows = await ImportRow.find({ jobId: job._id, status: { $in: ["valid", "existing"] }, outcome: { $exists: false } }).sort({ index: 1 }).limit(batchSize).lean();
    const results = new Map(); // row id -> {outcome, error}
    const tally = { created: 0, updated: 0, skipped: 0, failed: 0 };
    const activity = [];

    // 1) New contacts, inserted together
    const creates = rows.filter((r) => r.status === "valid");
    if (creates.length) {
      const startedAt = new Date(Date.now() - 1000);
      let inserted = [];
      try {
        inserted = await Contact.insertMany(creates.map((r) => contactDocFromRow(r, job)), { ordered: false });
      } catch (error) {
        inserted = error?.insertedDocs ?? [];
        if (!inserted.length && (error?.code === 11000 || error?.writeErrors)) {
          inserted = await Contact.find({ phoneNumber: { $in: creates.map((r) => r.normalized.phoneNumber) }, createdAt: { $gte: startedAt } }).select("_id phoneNumber").lean();
        }
        if (!error?.writeErrors && error?.code !== 11000 && !error?.insertedDocs) throw error;
      }
      const createdByPhone = new Map(inserted.map((c) => [c.phoneNumber, c._id]));
      for (const row of creates) {
        const contactId = createdByPhone.get(row.normalized.phoneNumber);
        if (contactId) {
          results.set(String(row._id), { outcome: "created" });
          tally.created += 1;
          activity.push({ action: "contact.created", entityType: "contact", entityId: contactId, description: `Imported from ${job.fileName} (row ${row.index})`, tone: "info", actorId: adminId });
        } else {
          results.set(String(row._id), { outcome: "skipped", error: "Number was added by someone else while the import was running" });
          tally.skipped += 1;
        }
      }
    }

    // 2) Existing contacts: skip or update
    for (const row of rows.filter((r) => r.status === "existing")) {
      if (job.options.duplicateHandling !== "update") {
        results.set(String(row._id), { outcome: "skipped", error: "Contact already exists" });
        tally.skipped += 1;
        continue;
      }
      try {
        const res = await updateExisting(row, job);
        results.set(String(row._id), { outcome: res.outcome, error: res.error });
        tally[res.outcome] += 1;
        if (res.outcome === "updated") activity.push({ action: "contact.updated", entityType: "contact", entityId: row.existingContactId, description: `Updated by import of ${job.fileName} (row ${row.index})`, tone: "info", actorId: adminId });
      } catch (error) {
        results.set(String(row._id), { outcome: "failed", error: String(error.message).slice(0, 200) });
        tally.failed += 1;
      }
    }

    if (rows.length) {
      await ImportRow.bulkWrite(rows.map((r) => ({ updateOne: { filter: { _id: r._id }, update: { $set: { outcome: results.get(String(r._id)).outcome, ...(results.get(String(r._id)).error ? { outcomeError: results.get(String(r._id)).error } : {}) } } } })), { ordered: false });
    }
    if (activity.length) await ActivityLog.insertMany(activity, { ordered: false });

    const remaining = await ImportRow.countDocuments({ jobId: job._id, status: { $in: ["valid", "existing"] }, outcome: { $exists: false } });
    const update = { $inc: { "progress.processed": rows.length, "progress.created": tally.created, "progress.updated": tally.updated, "progress.skipped": tally.skipped, "progress.failed": tally.failed }, $set: { lockUntil: null } };
    if (remaining === 0) Object.assign(update.$set, { status: "completed", completedAt: new Date() });
    const done = await ImportJob.findByIdAndUpdate(job._id, update, { returnDocument: "after" });

    if (remaining === 0) {
      await recountGroups(job.options.groupIds);
      await logActivity({ actorId: adminId, action: "contacts.imported", description: `Import of ${job.fileName} finished: ${done.progress.created} created, ${done.progress.updated} updated, ${done.progress.skipped} skipped, ${done.summary.invalid + done.summary.duplicatesInFile + done.summary.suppressed} rejected`, tone: "primary" });
    }
    return { job: serializeJob(done), done: remaining === 0, total: done.summary.valid + done.summary.existing, remaining };
  } catch (error) {
    await ImportJob.updateOne({ _id: job._id }, { $set: { lockUntil: null } });
    throw error instanceof AppError ? error : new AppError("The import hit an unexpected error and was paused. You can continue it", { status: 500, code: "IMPORT_PAUSED" });
  }
}

export async function cancelImport(id, adminId) {
  const job = await loadJob(id, adminId);
  if (job.status === "importing" && job.lockUntil && job.lockUntil > new Date()) throw conflict("The import is running right now");
  await ImportRow.deleteMany({ jobId: job._id });
  if (job.status === "completed") {
    await job.deleteOne(); // finished imports only lose their temporary rows; contacts are untouched
    return { removed: true, contactsKept: true };
  }
  job.status = "cancelled";
  await job.save();
  return { removed: true, contactsKept: true };
}

// ---------------------------------------------------------------------------
// Error report
// ---------------------------------------------------------------------------
const FORMULA_START = /^[=+\-@\t\r]/;
/** Spreadsheet formula injection guard: a cell that starts with = + - @ is prefixed with an apostrophe. */
export const csvSafe = (value) => (FORMULA_START.test(String(value ?? "")) ? `'${value}` : String(value ?? ""));

const STATUS_LABEL = { invalid: "Invalid", duplicate_in_file: "Duplicate in file", existing: "Already exists", suppressed: "Suppressed (opted out)" };

export async function buildErrorReport(id, adminId) {
  const job = await loadJob(id, adminId);
  const rows = await ImportRow.find({ jobId: job._id, $or: [{ status: { $in: ["invalid", "duplicate_in_file", "suppressed"] } }, { outcome: { $in: ["skipped", "failed"] } }, { status: "existing" }] }).sort({ index: 1 }).lean();
  const data = rows.map((row) => {
    const reason = [...(row.problems || []), row.outcomeError].filter(Boolean).join("; ");
    const label = row.status === "valid" || (row.status === "existing" && row.outcome) ? (row.outcome === "failed" ? "Failed" : row.outcome === "skipped" ? "Skipped" : STATUS_LABEL[row.status]) : STATUS_LABEL[row.status];
    return [row.index, label, reason || (row.status === "existing" ? "Contact already exists" : ""), ...row.cells].map(csvSafe);
  });
  const csv = Papa.unparse({ fields: ["Row", "Result", "Reason", ...job.headers.map(csvSafe)], data });
  return { csv: `\uFEFF${csv}`, count: rows.length, fileName: `import-report-${String(job._id).slice(-6)}.csv` };
}
