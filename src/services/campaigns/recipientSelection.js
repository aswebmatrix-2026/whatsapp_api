import { connectDB } from "../../lib/db/connect.js";
import { PHONE_REGEX } from "../../lib/utils/phone.js";
import { renderMessage, resolveTemplateValues } from "../../lib/personalization.js";
import { CampaignRecipient, Contact, MessageTemplate, Unsubscribe } from "../../models/index.js";
import { listCustomFieldKeys } from "../personalizationService.js";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const CHUNK = 500;
const STATUS_REASON = { blocked: "blocked", inactive: "inactive", archived: "archived", unsubscribed: "unsubscribed" };

/** Why a contact cannot receive this campaign, or null when it can. Order matters: the first failing rule is the reported reason. */
export function classifyContact(contact, ctx, { suppressed = false, now = Date.now() } = {}) {
  const phone = String(contact.phoneNumber ?? "");
  if (!PHONE_REGEX.test(phone) || !contact.countryCode || !phone.startsWith(String(contact.countryCode))) return "invalid_phone";
  if (contact.status !== "active") return STATUS_REASON[contact.status] ?? "inactive";
  if (contact.optOutAt) return "opted_out";
  if (contact.whatsappOptIn !== true) return "not_opted_in";
  if (suppressed) return "suppressed";
  if (ctx.messageType !== "template") {
    // Free-form text and media are only allowed inside the 24-hour customer service window.
    const at = contact.lastInboundAt ? new Date(contact.lastInboundAt).getTime() : 0;
    if (!at || now - at > WINDOW_MS) return "outside_window";
  }
  if (ctx.messageType === "template" && ctx.template) {
    const { missing } = resolveTemplateValues(ctx.template.components, ctx.mapping, contact);
    if (missing.length) return "missing_data";
  }
  if (ctx.messageType === "text") {
    const { missing } = renderMessage(ctx.messageContent, contact, { customFieldKeys: ctx.customKeys });
    if (missing.length) return "missing_data";
  }
  return null;
}

async function loadContext(campaign) {
  const ctx = { messageType: campaign.messageType, messageContent: campaign.messageContent || "", mapping: campaign.templateConfig?.mapping || {}, template: null, customKeys: [] };
  if (campaign.messageType === "template" && campaign.templateId) ctx.template = await MessageTemplate.findById(campaign.templateId).lean();
  if (campaign.messageType !== "image" && campaign.messageType !== "video" && campaign.messageType !== "document") ctx.customKeys = (await listCustomFieldKeys()).map((k) => k.key);
  return ctx;
}

const emptySummary = () => ({ selected: 0, removed: 0, duplicates: 0, invalid: 0, excluded: 0, eligible: 0, total: 0, byReason: {}, samples: { excluded: [], invalid: [] }, firstEligible: null });

/**
 * Works out who would receive a campaign. Used for the preview (nothing is written) and, with `persist`, to create the recipient rows.
 *
 *   selected    unique contacts found through the chosen groups and individual contacts
 *   removed     contacts the admin removed from this campaign (never stored)
 *   duplicates  extra copies merged away (same contact in several groups, or also picked individually, or a repeated phone number)
 *   invalid     phone number is not valid international format
 *   excluded    valid number but not allowed: opted out, never opted in, suppressed, blocked, inactive, outside the 24-hour window, missing data
 *   eligible    will be queued
 * Every excluded and invalid contact is stored as an "excluded" recipient with its reason when `persist` is on.
 */
export async function resolveAudience(campaign, { persist = false, sampleLimit = 25, now = Date.now() } = {}) {
  await connectDB();
  const summary = emptySummary();
  const groupSet = new Set((campaign.targetGroups || []).map(String));
  const individual = new Set((campaign.individualContacts || []).map(String));
  const removed = new Set((campaign.excludedContacts || []).map(String));
  const or = [];
  if (groupSet.size) or.push({ groups: { $in: [...groupSet] } });
  if (individual.size) or.push({ _id: { $in: [...individual] } });
  if (!or.length) return summary;

  const ctx = await loadContext(campaign);
  const seenPhones = new Set();
  let rows = [];

  const flush = async () => {
    if (!persist || !rows.length) return;
    try {
      await CampaignRecipient.insertMany(rows, { ordered: false });
    } catch (error) {
      // A (campaign, contact) pair that already exists is skipped; every other row is still inserted.
      if (error?.code !== 11000 && !error?.writeErrors) throw error;
    }
    rows = [];
  };

  const processChunk = async (chunk) => {
    const phones = chunk.map((c) => String(c.phoneNumber));
    const suppressed = new Set((await Unsubscribe.find({ phoneNumber: { $in: phones } }, { phoneNumber: 1 }).lean()).map((u) => u.phoneNumber));
    for (const contact of chunk) {
      const id = String(contact._id);
      const sources = (contact.groups || []).filter((g) => groupSet.has(String(g))).length + (individual.has(id) ? 1 : 0);
      summary.selected += 1;
      summary.duplicates += Math.max(0, sources - 1);
      if (removed.has(id)) {
        summary.removed += 1;
        continue;
      }
      let reason = null;
      if (seenPhones.has(contact.phoneNumber)) {
        summary.duplicates += 1;
        continue; // the same number under another contact record: the first one wins
      }
      seenPhones.add(contact.phoneNumber);
      reason = classifyContact(contact, ctx, { suppressed: suppressed.has(contact.phoneNumber), now });
      summary.total += 1;
      if (reason) {
        summary.byReason[reason] = (summary.byReason[reason] || 0) + 1;
        const bucket = reason === "invalid_phone" ? "invalid" : "excluded";
        summary[bucket] += 1;
        if (summary.samples[bucket].length < sampleLimit) summary.samples[bucket].push({ contactId: id, name: contact.name, phoneNumber: contact.phoneNumber, reason });
      } else {
        summary.eligible += 1;
        if (!summary.firstEligible) summary.firstEligible = contact;
      }
      if (persist) rows.push({ campaignId: campaign._id, contactId: contact._id, phoneNumber: String(contact.phoneNumber), contactName: contact.name, status: reason ? "excluded" : "queued", excludedReason: reason ?? undefined });
    }
    if (rows.length >= CHUNK) await flush();
  };

  let chunk = [];
  const cursor = Contact.find({ $or: or }).sort({ _id: 1 }).lean().cursor();
  for await (const contact of cursor) {
    chunk.push(contact);
    if (chunk.length >= CHUNK) {
      await processChunk(chunk);
      chunk = [];
    }
  }
  if (chunk.length) await processChunk(chunk);
  await flush();
  return summary;
}
