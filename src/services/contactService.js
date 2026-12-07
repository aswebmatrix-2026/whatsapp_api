import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate, escapeRegex, parseSort } from "../lib/db/paginate.js";
import { AppError, notFound, badRequest, conflict, normalizeDbError } from "../lib/errors.js";
import { normalizePhoneSmart } from "../lib/utils/phone.js";
import { CUSTOM_KEY_REGEX } from "../lib/personalization.js";
import { Contact, ContactGroup, CampaignRecipient, MessageLog, Unsubscribe } from "../models/index.js";
import { recountGroups } from "./groupService.js";
import { logActivity, listEntityActivity } from "./activityService.js";
import { checkContactEligibility } from "./eligibility.js";

const SORT_FIELDS = ["createdAt", "updatedAt", "name", "phoneNumber", "city", "status"];
// Consent fields (whatsappOptIn, optInSource, ...) are deliberately NOT here. They change only through consentService.
const WRITABLE = ["name", "email", "city", "tags", "groups", "customFields", "status"];
const EDITABLE_STATUSES = ["active", "inactive", "blocked"];
const OPT_IN_SOURCES = ["manual", "import", "website", "whatsapp", "api", "other"];

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid contact ID");
};
const pick = (data, keys) => Object.fromEntries(keys.filter((k) => data[k] !== undefined).map((k) => [k, data[k]]));

/** Accepts { key: value } with safe keys and short text values. Returns a plain object or undefined. */
export function sanitizeCustomFields(input) {
  if (input === undefined || input === null) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("Custom fields must be an object", { customFields: "Must be key/value pairs" });
  const entries = Object.entries(input);
  if (entries.length > 20) throw badRequest("At most 20 custom fields are allowed", { customFields: "At most 20 custom fields" });
  const out = {};
  for (const [key, value] of entries) {
    if (!CUSTOM_KEY_REGEX.test(key)) throw badRequest(`Invalid custom field name "${key}". Use letters, numbers and underscores, starting with a letter`, { customFields: `Invalid name "${key}"` });
    if (value === null || value === undefined || value === "") continue;
    if (!["string", "number", "boolean"].includes(typeof value)) throw badRequest(`Custom field "${key}" must be text`, { customFields: `"${key}" must be text` });
    const text = String(value).trim();
    if (text.length > 200) throw badRequest(`Custom field "${key}" is too long (max 200 characters)`, { customFields: `"${key}" is too long` });
    out[key] = text;
  }
  return out;
}

async function assertGroupsExist(groupIds = []) {
  if (!groupIds.length) return;
  groupIds.forEach((id) => {
    if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid group ID");
  });
  const found = await ContactGroup.countDocuments({ _id: { $in: groupIds } });
  if (found !== new Set(groupIds.map(String)).size) throw badRequest("One or more groups do not exist");
}

const consentFilter = {
  opted_in: { whatsappOptIn: true },
  opted_out: { whatsappOptIn: false, optOutAt: { $ne: null } },
  not_set: { whatsappOptIn: false, optOutAt: null },
};

export async function listContacts({ page, limit, search, status, consent, group, tag, city, sort } = {}) {
  await connectDB();
  const filter = status ? { status } : { status: { $ne: "archived" } };
  if (consent) {
    if (!consentFilter[consent]) throw badRequest("Unknown consent filter");
    Object.assign(filter, consentFilter[consent]);
  }
  if (group) {
    if (!mongoose.isValidObjectId(group)) throw badRequest("Invalid group ID");
    filter.groups = group;
  }
  if (tag) filter.tags = String(tag).toLowerCase();
  if (city) filter.city = { $regex: `^${escapeRegex(String(city).trim())}$`, $options: "i" };
  if (search) {
    const term = String(search).trim().slice(0, 100);
    const digits = term.replace(/\D/g, "");
    const or = [{ name: { $regex: escapeRegex(term), $options: "i" } }, { email: { $regex: escapeRegex(term), $options: "i" } }, { city: { $regex: escapeRegex(term), $options: "i" } }];
    if (digits.length >= 4) or.push({ phoneNumber: { $regex: escapeRegex(digits) } }); // matches with or without country code
    filter.$or = or;
  }
  return paginate(Contact, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS), populate: { path: "groups", select: "name" } });
}

export async function getContact(id) {
  assertId(id);
  await connectDB();
  const contact = await Contact.findById(id).populate("groups", "name").lean();
  if (!contact) throw notFound("Contact");
  return contact;
}

/** Everything the detail page needs in one call. */
export async function getContactDetail(id) {
  const contact = await getContact(id);
  const [activity, messages, suppressed, eligibility] = await Promise.all([
    listEntityActivity("contact", id, { limit: 50 }),
    MessageLog.find({ contactId: id }).sort({ timestamp: -1 }).limit(20).select("direction messageType status timestamp errorCode errorMessage").lean(),
    Unsubscribe.findOne({ phoneNumber: contact.phoneNumber }).lean(),
    checkContactEligibility(contact),
  ]);
  return { contact, activity, messages, suppression: suppressed ? { source: suppressed.source, reason: suppressed.reason, at: suppressed.unsubscribedAt } : null, eligibility };
}

export async function createContact(data = {}, ctx = {}) {
  await connectDB();
  let phone;
  try {
    const explicit = data.countryCode !== undefined && data.countryCode !== "";
    phone = normalizePhoneSmart(data.phoneNumber, explicit ? data.countryCode : process.env.DEFAULT_COUNTRY_CODE ?? "91", { explicitCountryCode: explicit });
  } catch (error) {
    throw badRequest(error.message, { phoneNumber: error.message });
  }
  if (data.groups) await assertGroupsExist(data.groups);
  if (data.status !== undefined && !EDITABLE_STATUSES.includes(data.status)) throw badRequest("Invalid status", { status: "Invalid status" });

  const doc = { ...pick(data, WRITABLE), ...phone, customFields: sanitizeCustomFields(data.customFields) };
  if (doc.customFields === undefined) delete doc.customFields;

  const suppressed = await Unsubscribe.exists({ phoneNumber: phone.phoneNumber });
  if (data.whatsappOptIn === true) {
    if (suppressed) throw badRequest("This number is on the suppression list and cannot be opted in", { whatsappOptIn: "Number is on the suppression list" });
    if (!OPT_IN_SOURCES.includes(data.optInSource)) throw badRequest("Choose where the consent came from", { optInSource: "Consent source is required" });
    Object.assign(doc, { whatsappOptIn: true, optInSource: data.optInSource, optInAt: data.optInAt ? new Date(data.optInAt) : new Date(), consentNote: data.consentNote });
  }
  if (suppressed) doc.status = "unsubscribed";

  try {
    const contact = await Contact.create(doc);
    await recountGroups(contact.groups);
    await logActivity({ actorId: ctx.actorId, action: "contact.created", entityType: "contact", entityId: contact._id, description: `Contact created${contact.whatsappOptIn ? ` with WhatsApp opt-in (${contact.optInSource})` : " (no WhatsApp consent recorded)"}`, tone: "info", ipAddress: ctx.ip });
    return contact.toObject();
  } catch (error) {
    if (error?.code === 11000) {
      const existing = await Contact.findOne({ phoneNumber: phone.phoneNumber }).select("_id name status").lean();
      throw new AppError("A contact with this phone number already exists", { status: 409, code: "CONFLICT", details: { phoneNumber: "Already exists", existingId: existing && String(existing._id), existingName: existing?.name } });
    }
    throw normalizeDbError(error);
  }
}

export async function updateContact(id, data = {}, ctx = {}) {
  assertId(id);
  await connectDB();
  const contact = await Contact.findById(id);
  if (!contact) throw notFound("Contact");
  if (contact.status === "archived") throw conflict("This contact is archived and cannot be edited");

  const before = contact.groups.map(String);
  if (data.groups) await assertGroupsExist(data.groups);
  if (data.status !== undefined && !EDITABLE_STATUSES.includes(data.status)) throw badRequest("Invalid status", { status: "Invalid status" });
  if (data.status === "active" && contact.status === "unsubscribed") throw badRequest("Remove the number from the suppression list before reactivating it");

  const changes = pick(data, WRITABLE);
  if (data.customFields !== undefined) changes.customFields = sanitizeCustomFields(data.customFields) ?? {};
  const changedFields = Object.keys(changes).filter((k) => JSON.stringify(contact[k]) !== JSON.stringify(changes[k]));
  Object.assign(contact, changes);

  try {
    await contact.save();
  } catch (error) {
    throw normalizeDbError(error);
  }
  await recountGroups([...before, ...contact.groups.map(String)]);
  if (changedFields.length) {
    await logActivity({ actorId: ctx.actorId, action: "contact.updated", entityType: "contact", entityId: contact._id, description: `Updated: ${changedFields.join(", ")}`, tone: "info", ipAddress: ctx.ip });
  }
  return contact.toObject();
}

/**
 * Safe deletion: a contact that has message history is archived (hidden, history kept).
 * Only contacts with no history are removed permanently.
 */
export async function deleteContact(id, ctx = {}) {
  assertId(id);
  await connectDB();
  const contact = await Contact.findById(id);
  if (!contact) throw notFound("Contact");

  const [hasRecipients, hasLogs] = await Promise.all([CampaignRecipient.exists({ contactId: id }), MessageLog.exists({ contactId: id })]);
  const groups = contact.groups.map(String);

  if (hasRecipients || hasLogs) {
    contact.status = "archived";
    contact.whatsappOptIn = false;
    await contact.save();
    await recountGroups(groups);
    await logActivity({ actorId: ctx.actorId, action: "contact.archived", entityType: "contact", entityId: contact._id, description: "Archived (message history kept)", tone: "warning", ipAddress: ctx.ip });
    return { deleted: false, archived: true };
  }

  await contact.deleteOne();
  await recountGroups(groups);
  await logActivity({ actorId: ctx.actorId, action: "contact.deleted", entityType: "contact", entityId: contact._id, description: `Contact ${contact.name} deleted`, tone: "warning", ipAddress: ctx.ip });
  return { deleted: true, archived: false };
}

/** Distinct values used for filter dropdowns. */
export async function listFilterOptions() {
  await connectDB();
  const [tags, cities] = await Promise.all([Contact.distinct("tags", { status: { $ne: "archived" } }), Contact.distinct("city", { status: { $ne: "archived" }, city: { $nin: [null, ""] } })]);
  return { tags: tags.sort().slice(0, 200), cities: cities.sort().slice(0, 200) };
}
