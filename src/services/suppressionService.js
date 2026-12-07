import { connectDB } from "../lib/db/connect.js";
import { paginate, escapeRegex } from "../lib/db/paginate.js";
import { badRequest } from "../lib/errors.js";
import { Contact, Unsubscribe } from "../models/index.js";
import { unsubscribe } from "./unsubscribeService.js";
import { logActivity } from "./activityService.js";

/**
 * The suppression list = numbers that must never be messaged (opted out, or added by hand).
 * Blocked contacts are excluded from every audience too, but are managed from the contact itself.
 */
export async function listSuppression({ page, limit, search } = {}) {
  await connectDB();
  const filter = {};
  const digits = String(search || "").replace(/\D/g, "");
  if (digits.length >= 3) filter.phoneNumber = { $regex: escapeRegex(digits) };
  const result = await paginate(Unsubscribe, filter, { page, limit, sort: { unsubscribedAt: -1 } });
  const contacts = await Contact.find({ phoneNumber: { $in: result.items.map((i) => i.phoneNumber) } }).select("name phoneNumber").lean();
  const byPhone = new Map(contacts.map((c) => [c.phoneNumber, c]));
  result.items = result.items.map((item) => ({ ...item, contactId: byPhone.get(item.phoneNumber)?._id ?? null, contactName: byPhone.get(item.phoneNumber)?.name ?? null }));
  const blocked = await Contact.countDocuments({ status: "blocked" });
  return { ...result, blockedContacts: blocked };
}

export async function addToSuppression({ phoneNumber, countryCode, reason } = {}, ctx = {}) {
  if (!phoneNumber) throw badRequest("Phone number is required", { phoneNumber: "Required" });
  const record = await unsubscribe({ phoneNumber, countryCode, source: "manual", reason: typeof reason === "string" ? reason.slice(0, 300) : undefined });
  await logActivity({ actorId: ctx.actorId, action: "consent.suppression_added", description: `Number ending ${record.phoneNumber.slice(-4)} added to suppression list`, tone: "warning", ipAddress: ctx.ip });
  return record;
}
