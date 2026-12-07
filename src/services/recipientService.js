import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate } from "../lib/db/paginate.js";
import { notFound, badRequest, conflict } from "../lib/errors.js";
import { Campaign, CampaignRecipient, Contact, MessageLog, PendingStatus, Unsubscribe } from "../models/index.js";
import { STATUS_RANK as RANK } from "../lib/campaigns/constants.js";
import { refreshCounters } from "./campaignService.js";
import { marketingEligibleFilter } from "./eligibility.js";
import { updateStatusByMessageId } from "./messageLogService.js";

const TIMESTAMP_FIELD = { sent: "sentAt", delivered: "deliveredAt", read: "readAt", failed: "failedAt" };
const FAILABLE_FROM = ["pending", "queued", "sending", "unconfirmed", "submitted", "sent"];

/**
 * Builds the recipient list from the campaign's target groups.
 * Only active, opted-in contacts that are not on the unsubscribe list are included.
 */
export async function buildRecipients(campaignId) {
  if (!mongoose.isValidObjectId(campaignId)) throw badRequest("Invalid campaign ID");
  await connectDB();
  const campaign = await Campaign.findById(campaignId).lean();
  if (!campaign) throw notFound("Campaign");
  if (!["draft", "scheduled"].includes(campaign.status)) throw conflict("Recipients can only be built for draft or scheduled campaigns");
  if (!campaign.targetGroups.length) throw badRequest("Choose at least one target group");

  const unsubscribed = new Set((await Unsubscribe.find({}, { phoneNumber: 1 }).lean()).map((row) => row.phoneNumber));
  // Only contacts who explicitly opted in and never opted out. Possession of a number is not consent.
  const cursor = Contact.find(marketingEligibleFilter({ groups: { $in: campaign.targetGroups } }), { phoneNumber: 1 }).lean().cursor();

  let batch = [];
  let added = 0;
  let skipped = 0;
  const flush = async () => {
    if (!batch.length) return;
    try {
      const result = await CampaignRecipient.insertMany(batch, { ordered: false });
      added += result.length;
    } catch (error) {
      // Duplicate (campaign, contact) pairs are ignored; every other row is still inserted.
      if (error?.code !== 11000 && !error?.writeErrors) throw error;
      added += error.insertedDocs?.length ?? 0;
    }
    batch = [];
  };

  for await (const contact of cursor) {
    if (unsubscribed.has(contact.phoneNumber)) {
      skipped += 1;
      continue;
    }
    batch.push({ campaignId, contactId: contact._id, phoneNumber: contact.phoneNumber });
    if (batch.length >= 500) await flush();
  }
  await flush();

  const updated = await refreshCounters(campaignId);
  return { added, skippedUnsubscribed: skipped, totalRecipients: updated.totalRecipients };
}

export async function listRecipients(campaignId, { page, limit, status } = {}) {
  if (!mongoose.isValidObjectId(campaignId)) throw badRequest("Invalid campaign ID");
  await connectDB();
  const filter = { campaignId };
  if (status) filter.status = status;
  return paginate(CampaignRecipient, filter, { page, limit, sort: { createdAt: 1, _id: 1 } });
}

/**
 * Moves a recipient forward (pending -> queued -> sent -> delivered -> read) or to failed.
 * Out-of-order webhook events are ignored, so a late "sent" can never overwrite "read".
 */
export async function markRecipientStatus({ recipientId, messageId, status, errorCode, errorMessage, at = new Date(), countAttempt = false }) {
  await connectDB();
  const filter = recipientId ? { _id: recipientId } : { messageId };
  if (!recipientId && !messageId) throw badRequest("recipientId or messageId is required");

  const set = { status };
  if (TIMESTAMP_FIELD[status]) set[TIMESTAMP_FIELD[status]] = at;
  if (messageId && recipientId) set.messageId = messageId;
  if (status === "failed") Object.assign(set, { errorCode, errorMessage });

  let allowedFrom;
  if (status === "failed") allowedFrom = FAILABLE_FROM;
  else if (status in RANK) allowedFrom = Object.keys(RANK).filter((s) => RANK[s] < RANK[status]);
  else if (status === "skipped") allowedFrom = ["pending", "queued"];
  else throw badRequest("Unknown recipient status");

  const update = { $set: set };
  // Attempts count real submissions to Meta (the campaign engine does that itself); webhook updates never add attempts.
  if (countAttempt) update.$inc = { attempts: 1 };

  return CampaignRecipient.findOneAndUpdate({ ...filter, status: { $in: allowedFrom } }, update, { returnDocument: "after" }).lean();
}

const CALLBACK = /^cr:([a-f0-9]{24})$/i;

/** Callback data attached to every campaign message. It comes back in the status webhooks and identifies the recipient row. */
export const callbackDataFor = (recipientId) => `cr:${recipientId}`;

/**
 * A status webhook whose message id is not stored on any recipient yet. If the message carried our callback data,
 * the recipient is found through it (this also repairs "unconfirmed" recipients whose API response was lost):
 * the message id is attached and the status applied. Returns the updated recipient, or null.
 */
export async function reconcileFromCallback({ callbackData, messageId, status, errorCode, errorMessage, at = new Date() }) {
  const match = CALLBACK.exec(String(callbackData ?? ""));
  if (!match || !messageId) return null;
  await connectDB();
  const recipient = await CampaignRecipient.findOne({ _id: match[1], $or: [{ messageId: null }, { messageId }] }).lean();
  if (!recipient) return null;
  if (!recipient.messageId) {
    await CampaignRecipient.updateOne({ _id: recipient._id, messageId: null }, { $set: { messageId, waId: recipient.waId, submittedAt: recipient.submittedAt ?? at } });
    const campaign = await Campaign.findById(recipient.campaignId).select("messageType").lean();
    try {
      await MessageLog.updateOne(
        { messageId },
        { $setOnInsert: { campaignId: recipient.campaignId, contactId: recipient.contactId, phoneNumber: recipient.phoneNumber, direction: "outbound", messageType: campaign?.messageType ?? "other", status: "submitted", timestamp: at } },
        { upsert: true },
      );
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  await updateStatusByMessageId(messageId, status, errorCode, errorMessage);
  return markRecipientStatus({ recipientId: recipient._id, messageId, status, errorCode, errorMessage, at });
}

/** Keeps a status for a message id we do not know yet (the webhook beat our own database write). */
export async function stashPendingStatus({ messageId, status, errorCode, errorMessage, at = new Date() }) {
  await connectDB();
  try {
    await PendingStatus.updateOne({ messageId, status }, { $setOnInsert: { at, errorCode, errorMessage } }, { upsert: true });
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }
}

const PENDING_ORDER = { sent: 1, delivered: 2, read: 3, failed: 4 };

/** Called right after a message id is stored: applies any status that arrived earlier. */
export async function applyPendingStatuses(messageId) {
  await connectDB();
  const rows = await PendingStatus.find({ messageId }).lean();
  if (!rows.length) return 0;
  rows.sort((a, b) => PENDING_ORDER[a.status] - PENDING_ORDER[b.status]);
  const touched = new Set();
  for (const row of rows) {
    await updateStatusByMessageId(messageId, row.status, row.errorCode, row.errorMessage);
    const recipient = await markRecipientStatus({ messageId, status: row.status, errorCode: row.errorCode, errorMessage: row.errorMessage, at: row.at });
    if (recipient?.campaignId) touched.add(String(recipient.campaignId));
  }
  await PendingStatus.deleteMany({ messageId });
  for (const id of touched) await refreshCounters(id);
  return rows.length;
}
