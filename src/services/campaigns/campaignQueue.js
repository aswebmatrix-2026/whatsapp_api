import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { connectDB } from "../../lib/db/connect.js";
import { CampaignRecipient } from "../../models/index.js";
import { resolveAudience } from "./recipientSelection.js";

/**
 * MongoDB-backed queue. The recipient rows ARE the queue, so nothing is lost when the process restarts:
 *   queued  -> claimed atomically (findOneAndUpdate) -> sending -> submitted | failed | unconfirmed | queued (retry)
 *
 * Idempotency rules enforced here:
 *   1. (campaignId, contactId) is unique: one row per person per campaign.
 *   2. A claim stamps a fresh `sendToken`. Every later write is conditional on {status: "sending", sendToken},
 *      so a worker that lost its lease can never overwrite the result of whoever owns the recipient now.
 *   3. `submitStartedAt` is written BEFORE the request to Meta. After that moment an unknown outcome is "unconfirmed",
 *      never "queued again".
 */

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const owned = (recipient) => ({ _id: recipient._id, sendToken: recipient.sendToken, status: "sending" });
const CLEAR_LEASE = { leaseUntil: 1, lockedBy: 1 };

/** Creates the recipient rows (queued / excluded) from the campaign's audience. Idempotent for the same campaign. */
export async function materializeRecipients(campaign) {
  return resolveAudience(campaign, { persist: true });
}

/** Atomically takes the oldest due recipient of one campaign. Returns null when nothing is due. */
export async function claimNextRecipient(campaignId, { workerId, leaseMs, now = new Date() }) {
  await connectDB();
  return CampaignRecipient.findOneAndUpdate(
    { campaignId: oid(campaignId), status: "queued", $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
    { $set: { status: "sending", sendToken: randomUUID(), lockedBy: workerId, leaseUntil: new Date(now.getTime() + leaseMs), submitStartedAt: null } },
    { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: "after" },
  ).lean();
}

/**
 * The point of no return. Must succeed before the request to Meta is made; if it returns null this worker no longer owns
 * the recipient and must NOT send. Counts the attempt.
 */
export async function markSubmitStarted(recipient, now = new Date()) {
  return CampaignRecipient.findOneAndUpdate(owned(recipient), { $set: { submitStartedAt: now }, $inc: { attempts: 1 } }, { returnDocument: "after" }).lean();
}

/**
 * Meta accepted the message. Stores the message id and moves to "submitted" (never backwards: a webhook may already have
 * moved the row to sent/delivered/read, or reconciled it through the callback data).
 */
export async function markSubmitted(recipient, { messageId, waId, at = new Date() }) {
  const moved = await CampaignRecipient.updateOne({ ...owned(recipient) }, { $set: { status: "submitted", messageId, waId, submittedAt: at, nextAttemptAt: null }, $unset: { ...CLEAR_LEASE, errorCode: 1, errorMessage: 1, errorCategory: 1 } });
  if (moved.matchedCount) return "submitted";
  // The row is no longer "sending" (a status webhook beat us, or the row was reconciled). Make sure the message id is still stored.
  await CampaignRecipient.updateOne({ _id: recipient._id, sendToken: recipient.sendToken, messageId: null }, { $set: { messageId, waId, submittedAt: at } });
  return "already_advanced";
}

export const markFailed = (recipient, { errorCode, errorMessage, errorCategory, at = new Date() }) =>
  CampaignRecipient.updateOne(owned(recipient), { $set: { status: "failed", failedAt: at, errorCode, errorMessage: String(errorMessage ?? "").slice(0, 500), errorCategory, nextAttemptAt: null }, $unset: CLEAR_LEASE });

export const markExcluded = (recipient, reason) =>
  CampaignRecipient.updateOne(owned(recipient), { $set: { status: "excluded", excludedReason: reason, nextAttemptAt: null }, $unset: CLEAR_LEASE });

/** Outcome unknown: the request may or may not have been accepted. Kept out of the queue until a webhook or a human resolves it. */
export const markUnconfirmed = (recipient, { errorCode, errorMessage, errorCategory }) =>
  CampaignRecipient.updateOne(owned(recipient), { $set: { status: "unconfirmed", errorCode, errorMessage: String(errorMessage ?? "").slice(0, 500), errorCategory, nextAttemptAt: null }, $unset: CLEAR_LEASE });

/** Meta REFUSED the request with a retryable error (so it was not accepted): try again later. */
export const requeueForRetry = (recipient, { nextAttemptAt, errorCode, errorMessage, errorCategory }) =>
  CampaignRecipient.updateOne(owned(recipient), { $set: { status: "queued", nextAttemptAt, errorCode, errorMessage: String(errorMessage ?? "").slice(0, 500), errorCategory }, $unset: CLEAR_LEASE });

/** Gives a claimed recipient back without it counting as an attempt (campaign paused, systemic problem, lost race). */
export const releaseUnsent = (recipient, { refundAttempt = false } = {}) =>
  CampaignRecipient.updateOne(owned(recipient), { $set: { status: "queued" }, $unset: CLEAR_LEASE, ...(refundAttempt ? { $inc: { attempts: -1 } } : {}) });

/** Cancel: everything still waiting is cancelled. Messages already being submitted finish; "unconfirmed" rows stay visible. */
export async function cancelQueued(campaignId, at = new Date()) {
  await connectDB();
  const res = await CampaignRecipient.updateMany({ campaignId: oid(campaignId), status: { $in: ["queued", "pending"] } }, { $set: { status: "cancelled", cancelledAt: at, nextAttemptAt: null } });
  return res.modifiedCount;
}

export async function queueCounts(campaignId) {
  await connectDB();
  const rows = await CampaignRecipient.aggregate([{ $match: { campaignId: oid(campaignId) } }, { $group: { _id: "$status", count: { $sum: 1 } } }]);
  return Object.fromEntries(rows.map((row) => [row._id, row.count]));
}

/** When the earliest delayed (retry backoff) recipient becomes due, or null. */
export async function nextWakeTime(campaignId, now = new Date()) {
  await connectDB();
  const next = await CampaignRecipient.findOne({ campaignId: oid(campaignId), status: "queued", nextAttemptAt: { $gt: now } }).sort({ nextAttemptAt: 1 }).select("nextAttemptAt").lean();
  return next?.nextAttemptAt ?? null;
}

/** Removes every row of a campaign that has not been sent at all. Refuses when anything was already submitted. */
export async function purgeUnsentRecipients(campaignId) {
  await connectDB();
  const touched = await CampaignRecipient.exists({ campaignId: oid(campaignId), status: { $nin: ["pending", "queued", "excluded", "cancelled"] } });
  if (touched) return { purged: 0, blocked: true };
  const res = await CampaignRecipient.deleteMany({ campaignId: oid(campaignId) });
  return { purged: res.deletedCount, blocked: false };
}
