import { connectDB } from "../lib/db/connect.js";
import { Contact, Unsubscribe } from "../models/index.js";

/**
 * THE single definition of "who may receive a campaign".
 * A contact must be active, explicitly opted in, and never opted out. Having a phone number is NOT consent.
 * Every audience query (campaign recipients, group audience counts, test sends) must use this filter.
 */
export const marketingEligibleFilter = (extra = {}) => ({ status: "active", whatsappOptIn: true, optOutAt: null, ...extra });

export function isEligibleForMarketing(contact) {
  return Boolean(contact && contact.status === "active" && contact.whatsappOptIn === true && !contact.optOutAt);
}

export async function isSuppressed(phoneNumber) {
  await connectDB();
  return Boolean(await Unsubscribe.exists({ phoneNumber: String(phoneNumber).replace(/\D/g, "") }));
}

/** Full check including the suppression list. Returns { ok, reason }. */
export async function checkContactEligibility(contact) {
  if (!contact) return { ok: false, reason: "Contact not found" };
  if (contact.status !== "active") return { ok: false, reason: `Contact is ${contact.status}` };
  if (!contact.whatsappOptIn) return { ok: false, reason: "Contact has not opted in to WhatsApp messages" };
  if (contact.optOutAt) return { ok: false, reason: "Contact has opted out" };
  if (await isSuppressed(contact.phoneNumber)) return { ok: false, reason: "Number is on the suppression list" };
  return { ok: true };
}

export async function countEligible(groupIds) {
  await connectDB();
  return Contact.countDocuments(marketingEligibleFilter(groupIds?.length ? { groups: { $in: groupIds } } : {}));
}
