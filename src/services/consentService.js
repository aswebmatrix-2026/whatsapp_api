import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { Contact, Unsubscribe } from "../models/index.js";
import { logActivity } from "./activityService.js";
import { unsubscribe, removeUnsubscribe } from "./unsubscribeService.js";

/**
 * WhatsApp consent rules enforced here:
 *  - Opt-in is only ever recorded as an explicit action with a source (and ideally a note/proof).
 *  - Possession of a phone number is never treated as consent.
 *  - An opt-out puts the number on the suppression list; it can only come back through an explicit,
 *    confirmed removal followed by a NEW recorded opt-in.
 */
export const CONSENT_SOURCES = ["manual", "import", "website", "whatsapp", "api", "other"];

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid contact ID");
};

export async function recordOptIn(id, { source, consentedAt, note, confirm } = {}, ctx = {}) {
  assertId(id);
  if (confirm !== true) throw badRequest("Confirm that this person agreed to receive WhatsApp messages from you", { confirm: "Confirmation is required" });
  if (!CONSENT_SOURCES.includes(source)) throw badRequest("Choose where the consent came from", { source: "Consent source is required" });
  const when = consentedAt ? new Date(consentedAt) : new Date();
  if (Number.isNaN(when.getTime())) throw badRequest("Invalid consent date", { consentedAt: "Invalid date" });
  if (when.getTime() > Date.now() + 60_000) throw badRequest("Consent date cannot be in the future", { consentedAt: "Cannot be in the future" });

  await connectDB();
  const contact = await Contact.findById(id);
  if (!contact) throw notFound("Contact");
  if (contact.status === "archived") throw conflict("Archived contacts cannot be opted in");
  if (contact.status === "blocked") throw conflict("Blocked contacts cannot be opted in");
  if (await Unsubscribe.exists({ phoneNumber: contact.phoneNumber })) {
    throw conflict("This number is on the suppression list. Remove it from the list first (and only if the person has asked to hear from you again).");
  }

  contact.whatsappOptIn = true;
  contact.optInSource = source;
  contact.optInAt = when;
  contact.optOutAt = null;
  contact.consentNote = typeof note === "string" && note.trim() ? note.trim().slice(0, 300) : undefined;
  if (contact.status === "unsubscribed" || contact.status === "inactive") contact.status = "active";
  await contact.save();

  await logActivity({ actorId: ctx.actorId, action: "consent.opt_in", entityType: "contact", entityId: contact._id, description: `WhatsApp opt-in recorded (${source})${contact.consentNote ? `: ${contact.consentNote}` : ""}`, tone: "primary", ipAddress: ctx.ip });
  return contact.toObject();
}

export async function recordOptOut(id, { reason } = {}, ctx = {}) {
  assertId(id);
  await connectDB();
  const contact = await Contact.findById(id).lean();
  if (!contact) throw notFound("Contact");
  await unsubscribe({ phoneNumber: contact.phoneNumber, international: true, source: ctx.source || "manual", reason: typeof reason === "string" ? reason.slice(0, 300) : undefined });
  const updated = await Contact.findById(id).lean();
  await logActivity({ actorId: ctx.actorId, action: "consent.opt_out", entityType: "contact", entityId: id, description: `Opted out and added to suppression list${reason ? `: ${reason}` : ""}`, tone: "warning", ipAddress: ctx.ip });
  return updated;
}

/** Removes a number from the suppression list. The contact stays NOT opted in until consent is recorded again. */
export async function removeFromSuppression(phoneNumber, { confirm, note } = {}, ctx = {}) {
  if (confirm !== true) throw badRequest("Confirm that this person has asked to hear from you again", { confirm: "Confirmation is required" });
  await connectDB();
  const digits = String(phoneNumber).replace(/\D/g, "");
  const result = await removeUnsubscribe(digits);
  if (!result.removed) throw notFound("Suppression entry");
  const contact = await Contact.findOne({ phoneNumber: digits }).select("_id").lean();
  await logActivity({ actorId: ctx.actorId, action: "consent.suppression_removed", entityType: contact ? "contact" : undefined, entityId: contact?._id, description: `Removed from suppression list${note ? `: ${String(note).slice(0, 200)}` : ""}. Opt-in must be recorded again before messaging`, tone: "warning", ipAddress: ctx.ip });
  return { removed: true, contactId: contact ? String(contact._id) : null };
}
