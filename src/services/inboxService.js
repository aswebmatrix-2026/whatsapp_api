import { connectDB } from "../lib/db/connect.js";
import { paginate } from "../lib/db/paginate.js";
import { Contact, MessageLog } from "../models/index.js";
import { checkContactEligibility } from "./eligibility.js";
import { WINDOW_MS } from "./whatsapp/sendService.js";

const INBOUND_FIELDS = "phoneNumber contactId messageType rawType messageId content media contextMessageId timestamp";
const CONTACT_FIELDS = "name phoneNumber status whatsappOptIn optOutAt lastInboundAt";

/**
 * Whether we may send a free-form reply to this contact right now. The same two rules sendTextToContact enforces:
 * the contact is eligible (opted in, active, not suppressed) and has messaged us within the last 24 hours.
 */
export async function replyDecision(contact) {
  const eligibility = await checkContactEligibility(contact);
  if (!eligibility.ok) return { canReply: false, reason: eligibility.reason };
  const at = contact.lastInboundAt ? new Date(contact.lastInboundAt).getTime() : 0;
  if (!at || Date.now() - at > WINDOW_MS) {
    return { canReply: false, reason: "The 24-hour reply window has closed. Send an approved template instead." };
  }
  return { canReply: true, reason: null };
}

/** Incoming messages, newest first, with whether each one can be answered from here. */
export async function listInbox({ page, limit } = {}) {
  await connectDB();
  const result = await paginate(MessageLog, { direction: "inbound" }, { page, limit, sort: { timestamp: -1, _id: -1 }, select: INBOUND_FIELDS });

  const contactIds = [...new Set(result.items.map((i) => i.contactId).filter(Boolean).map(String))];
  const contacts = contactIds.length ? await Contact.find({ _id: { $in: contactIds } }).select(CONTACT_FIELDS).lean() : [];
  const byId = new Map(contacts.map((c) => [String(c._id), c]));
  const decisions = new Map(await Promise.all(contacts.map(async (c) => [String(c._id), await replyDecision(c)])));

  const items = result.items.map((i) => {
    const contact = i.contactId ? byId.get(String(i.contactId)) : undefined;
    const decision = contact
      ? decisions.get(String(contact._id))
      : { canReply: false, reason: "This number is not a saved contact. Only saved contacts who have opted in can be replied to here." };
    return {
      id: String(i._id),
      messageId: i.messageId ?? null,
      phoneNumber: i.phoneNumber,
      contactId: contact ? String(contact._id) : null,
      contactName: contact?.name ?? null,
      messageType: i.messageType,
      rawType: i.rawType ?? null,
      content: i.content ?? null,
      media: i.media ?? null,
      contextMessageId: i.contextMessageId ?? null,
      receivedAt: i.timestamp,
      canReply: decision.canReply,
      replyBlockedReason: decision.reason,
    };
  });
  return { items, pagination: result.pagination };
}
