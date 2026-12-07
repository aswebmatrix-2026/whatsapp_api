import mongoose from "mongoose";
import { connectDB } from "../../lib/db/connect.js";
import { paginate, escapeRegex } from "../../lib/db/paginate.js";
import { badRequest, conflict, notFound } from "../../lib/errors.js";
import { Campaign, CampaignRecipient, ScheduledCampaign } from "../../models/index.js";
import { displayTimezone } from "../../lib/utils/timezone.js";
import { resolveScheduleInput, upsertSchedule } from "../scheduleService.js";
import { readHeartbeat } from "../workers/workerRuntime.js";
import { refreshCounters } from "../campaignService.js";
import { validateTemplateUsage } from "../templateValidationService.js";
import { loadCredentials } from "../whatsapp/credentials.js";
import { logActivity } from "../activityService.js";
import { cancelQueued, materializeRecipients, purgeUnsentRecipients, queueCounts } from "./campaignQueue.js";

const assertId = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid campaign ID");
};
const oid = (id) => new mongoose.Types.ObjectId(String(id));

async function load(id) {
  assertId(id);
  await connectDB();
  const campaign = await Campaign.findById(id).lean();
  if (!campaign) throw notFound("Campaign");
  return campaign;
}

/** Used by the engine itself when a problem would hit every recipient. Nothing is lost: unsent recipients stay queued. */
export async function autoPauseCampaign(id, reason) {
  await connectDB();
  const res = await Campaign.updateOne({ _id: id, status: { $in: ["running", "queued"] } }, { $set: { status: "paused", pauseReason: String(reason).slice(0, 300), lastError: String(reason).slice(0, 300) }, $unset: { runner: 1 } });
  if (res.modifiedCount) await logActivity({ action: "campaign.auto_paused", entityType: "campaign", entityId: id, description: `Campaign paused automatically: ${reason}`.slice(0, 290), tone: "warning" });
  await refreshCounters(id).catch(() => {});
  return res.modifiedCount > 0;
}

/**
 * Final confirmation. Nothing is sent before this succeeds.
 *  - needs { confirm: true } and the eligible count the admin SAW in the preview; if the audience changed meanwhile it is refused
 *  - freezes the recipient list (one row per person) and moves the campaign to queued (or scheduled)
 */
export async function startCampaign(id, { confirm, expectedEligible, scheduleAt, scheduleLocal, timezone } = {}, ctx = {}) {
  const campaign = await load(id);
  if (confirm !== true) throw badRequest("Final confirmation is required before a campaign can be sent", { confirm: "Please confirm" });
  if (!Number.isInteger(expectedEligible)) throw badRequest("Open the preview first: the confirmed recipient count is required", { expectedEligible: "Missing" });
  if (campaign.status !== "draft") throw conflict(`A ${campaign.status} campaign cannot be started`);
  if (!campaign.targetGroups?.length && !campaign.individualContacts?.length) throw badRequest("Choose at least one group or contact");
  // The send time is stored as a UTC instant; the zone and the wall-clock text the admin typed are kept only for display.
  const schedule = scheduleAt || scheduleLocal ? resolveScheduleInput({ scheduleAt, scheduleLocal, timezone }) : null;
  const when = schedule?.when ?? null;
  await loadCredentials(); // fails early with a clear message when WhatsApp is not configured
  if (campaign.messageType === "template") {
    const check = await validateTemplateUsage({ templateId: String(campaign.templateId), mapping: campaign.templateConfig?.mapping || {}, headerMediaId: campaign.templateConfig?.headerMediaId ? String(campaign.templateConfig.headerMediaId) : undefined, couponCode: campaign.templateConfig?.couponCode, language: campaign.language || undefined });
    if (!check.valid) throw conflict(`The template is not usable: ${check.problems.join(". ")}`);
  }

  // Lock so a double click cannot build the recipient list twice.
  const locked = await Campaign.findOneAndUpdate({ _id: id, status: "draft", launchLockAt: null }, { $set: { launchLockAt: new Date() } }, { returnDocument: "after" }).lean();
  if (!locked) throw conflict("This campaign is already being started");
  try {
    const purge = await purgeUnsentRecipients(id);
    if (purge.blocked) throw conflict("This campaign already has sent messages and cannot be rebuilt");
    const audience = await materializeRecipients(locked);
    if (audience.eligible !== expectedEligible) {
      await purgeUnsentRecipients(id);
      throw conflict(`The audience changed since you reviewed it (${expectedEligible} then, ${audience.eligible} now). Review the preview again.`, { eligibleNow: audience.eligible });
    }
    if (audience.eligible === 0) {
      await purgeUnsentRecipients(id);
      throw badRequest("There are no eligible recipients to send to");
    }
    const status = when ? "scheduled" : "queued";
    await Campaign.updateOne(
      { _id: id },
      { $set: { status, scheduledAt: when, confirmedAt: new Date(), confirmedBy: ctx.actorId ?? null, pauseReason: undefined, lastError: undefined, audience: { confirmedEligible: audience.eligible, invalid: audience.invalid, excluded: audience.excluded, duplicates: audience.duplicates, removed: audience.removed } }, $unset: { launchLockAt: 1, pauseReason: 1, lastError: 1 } },
    );
    if (schedule) {
      try {
        await upsertSchedule(id, schedule);
      } catch (error) {
        // No job means the campaign would never start: undo the confirmation so the admin can try again.
        await Campaign.updateOne({ _id: id }, { $set: { status: "draft", confirmedAt: null, scheduledAt: null } });
        await purgeUnsentRecipients(id);
        throw error;
      }
    }
    await refreshCounters(id);
    await logActivity({ actorId: ctx.actorId, action: "campaign.confirmed", entityType: "campaign", entityId: id, description: `Campaign "${campaign.name}" confirmed for ${audience.eligible} recipients${when ? ` (scheduled for ${schedule.local} ${schedule.zone})` : ""}`, tone: "info", ipAddress: ctx.ip });
    return { campaign: await load(id), audience: { eligible: audience.eligible, invalid: audience.invalid, excluded: audience.excluded, duplicates: audience.duplicates, removed: audience.removed } };
  } catch (error) {
    await Campaign.updateOne({ _id: id }, { $unset: { launchLockAt: 1 } });
    throw error;
  }
}

export async function pauseCampaign(id, ctx = {}) {
  await load(id);
  const res = await Campaign.findOneAndUpdate({ _id: id, status: { $in: ["scheduled", "queued", "running"] } }, { $set: { status: "paused", pauseReason: "Paused by an admin" }, $unset: { runner: 1 } }, { returnDocument: "after" }).lean();
  if (!res) throw conflict("Only a scheduled, queued or running campaign can be paused");
  // A scheduled campaign keeps its time: the job is put on hold (not deleted) and re-armed when the campaign is resumed.
  if (res.scheduledAt && res.scheduledAt > new Date()) await ScheduledCampaign.updateOne({ campaignId: id, status: "pending" }, { $set: { status: "cancelled", heldAt: new Date() } });
  await logActivity({ actorId: ctx.actorId, action: "campaign.paused", entityType: "campaign", entityId: id, description: `Campaign "${res.name}" paused`, tone: "warning", ipAddress: ctx.ip });
  await refreshCounters(id);
  return res;
}

export async function resumeCampaign(id, ctx = {}) {
  const campaign = await load(id);
  if (campaign.status !== "paused") throw conflict("Only a paused campaign can be resumed");
  // Fail now (not silently in the worker) if the cause of an automatic pause is still there.
  await loadCredentials();
  if (campaign.messageType === "template") {
    const check = await validateTemplateUsage({ templateId: String(campaign.templateId), mapping: campaign.templateConfig?.mapping || {}, headerMediaId: campaign.templateConfig?.headerMediaId ? String(campaign.templateConfig.headerMediaId) : undefined, couponCode: campaign.templateConfig?.couponCode, language: campaign.language || undefined });
    if (!check.valid) throw conflict(`The template is not usable: ${check.problems.join(". ")}`);
  }
  // Paused before its send time: go back to "scheduled" (never send early). Paused after it: continue sending.
  const held = await ScheduledCampaign.findOne({ campaignId: id, status: "cancelled", heldAt: { $ne: null } }).lean();
  const stillFuture = Boolean(held && held.scheduledFor.getTime() > Date.now() + 1000);
  const res = await Campaign.findOneAndUpdate({ _id: id, status: "paused" }, { $set: { status: stillFuture ? "scheduled" : "queued" }, $unset: { pauseReason: 1, lastError: 1, "throttle.until": 1, "throttle.reason": 1 } }, { returnDocument: "after" }).lean();
  if (!res) throw conflict("The campaign is no longer paused");
  if (held) await ScheduledCampaign.updateOne({ _id: held._id }, stillFuture ? { $set: { status: "pending", heldAt: null, attempts: 0, nextAttemptAt: null } } : { $set: { status: "completed", heldAt: null, completedAt: new Date() } });
  await logActivity({ actorId: ctx.actorId, action: "campaign.resumed", entityType: "campaign", entityId: id, description: `Campaign "${res.name}" resumed`, tone: "info", ipAddress: ctx.ip });
  return res;
}

/** Everything still waiting is cancelled. A message being submitted at this very moment finishes; unconfirmed ones stay visible. */
export async function cancelCampaign(id, ctx = {}) {
  const campaign = await load(id);
  if (!["scheduled", "queued", "running", "paused"].includes(campaign.status)) throw conflict(`A ${campaign.status} campaign cannot be cancelled`);
  const res = await Campaign.findOneAndUpdate({ _id: id, status: { $in: ["scheduled", "queued", "running", "paused"] } }, { $set: { status: "cancelled", completedAt: new Date() }, $unset: { runner: 1 } }, { returnDocument: "after" }).lean();
  if (!res) throw conflict("The campaign can no longer be cancelled");
  const cancelled = await cancelQueued(id);
  await ScheduledCampaign.updateOne({ campaignId: id, status: { $in: ["pending", "processing"] } }, { $set: { status: "cancelled" } });
  await refreshCounters(id);
  await logActivity({ actorId: ctx.actorId, action: "campaign.cancelled", entityType: "campaign", entityId: id, description: `Campaign "${res.name}" cancelled (${cancelled} queued messages removed)`, tone: "warning", ipAddress: ctx.ip });
  return { campaign: await load(id), cancelled };
}

/** A scheduled campaign goes back to draft (recipient list discarded) so it can be edited and confirmed again. */
export async function returnToDraft(id, ctx = {}) {
  const campaign = await load(id);
  if (campaign.status !== "scheduled") throw conflict("Only a scheduled campaign can be returned to draft");
  const purge = await purgeUnsentRecipients(id);
  if (purge.blocked) throw conflict("Messages were already sent for this campaign");
  await ScheduledCampaign.updateOne({ campaignId: id }, { $set: { status: "cancelled" } });
  await Campaign.updateOne({ _id: id, status: "scheduled" }, { $set: { status: "draft", scheduledAt: null, confirmedAt: null, totalRecipients: 0, eligibleCount: 0, queuedCount: 0, excludedCount: 0 } });
  await logActivity({ actorId: ctx.actorId, action: "campaign.returned_to_draft", entityType: "campaign", entityId: id, description: `Campaign "${campaign.name}" returned to draft`, tone: "info", ipAddress: ctx.ip });
  return load(id);
}

/** Failed recipients that Meta NEVER accepted (no message id) go back to the queue. Accepted-then-failed ones are not touched. */
export async function retryFailed(id, ctx = {}) {
  const campaign = await load(id);
  if (!["paused", "completed"].includes(campaign.status)) throw conflict("Pause or finish the campaign before retrying failed messages");
  const res = await CampaignRecipient.updateMany({ campaignId: oid(id), status: "failed", messageId: null }, { $set: { status: "queued", nextAttemptAt: null, attempts: 0 }, $unset: { errorCode: 1, errorMessage: 1, errorCategory: 1, failedAt: 1 } });
  if (res.modifiedCount && campaign.status === "completed") await Campaign.updateOne({ _id: id, status: "completed" }, { $set: { status: "queued", completedAt: null } });
  await refreshCounters(id);
  await logActivity({ actorId: ctx.actorId, action: "campaign.retry_failed", entityType: "campaign", entityId: id, description: `${res.modifiedCount} failed messages queued again`, tone: "info", ipAddress: ctx.ip });
  return { requeued: res.modifiedCount };
}

/**
 * A human decides what happens to an "unconfirmed" message.
 *   mark_failed : treat as not delivered (no new message is created)
 *   resend      : queue it again. This CAN deliver a second copy if the first was in fact accepted, so it needs confirmDuplicateRisk.
 */
export async function resolveUnconfirmed(id, recipientId, { action, confirmDuplicateRisk } = {}, ctx = {}) {
  await load(id);
  if (!mongoose.isValidObjectId(recipientId)) throw badRequest("Invalid recipient ID");
  if (!["mark_failed", "resend"].includes(action)) throw badRequest("action must be mark_failed or resend");
  const filter = { _id: recipientId, campaignId: oid(id), status: "unconfirmed" };
  let res;
  if (action === "mark_failed") {
    res = await CampaignRecipient.findOneAndUpdate(filter, { $set: { status: "failed", failedAt: new Date(), errorCode: "UNCONFIRMED_RESOLVED", errorMessage: "Marked as not delivered by an admin after an unknown outcome" } }, { returnDocument: "after" }).lean();
  } else {
    if (confirmDuplicateRisk !== true) throw badRequest("Sending again may deliver a second copy if the first was accepted. Confirm that you accept this", { confirmDuplicateRisk: "Confirmation required" });
    res = await CampaignRecipient.findOneAndUpdate({ ...filter, messageId: null }, { $set: { status: "queued", nextAttemptAt: null }, $unset: { errorCode: 1, errorMessage: 1, errorCategory: 1 } }, { returnDocument: "after" }).lean();
    if (res) await Campaign.updateOne({ _id: id, status: "completed" }, { $set: { status: "queued", completedAt: null } });
  }
  if (!res) throw conflict("This recipient is no longer unconfirmed");
  await refreshCounters(id);
  await logActivity({ actorId: ctx.actorId, action: `campaign.unconfirmed_${action}`, entityType: "campaign", entityId: id, description: `Unconfirmed message resolved: ${action}`, tone: "warning", ipAddress: ctx.ip });
  return res;
}

/** Both background processes report a heartbeat; the UI warns when one is not running. */
export async function getWorkerHealth() {
  const [campaign, scheduler] = await Promise.all([readHeartbeat("campaign"), readHeartbeat("scheduler")]);
  return { alive: campaign.alive, lastBeatAt: campaign.lastBeatAt, campaign, scheduler };
}

/** Live numbers straight from the recipient rows (the counters stored on the campaign can lag by a second or two). */
export async function getProgress(id) {
  const campaign = await load(id);
  const by = await queueCounts(id);
  const n = (k) => by[k] || 0;
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  const excluded = n("excluded") + n("skipped");
  const failedAfterAccept = await CampaignRecipient.countDocuments({ campaignId: oid(id), status: "failed", messageId: { $ne: null } });
  const stats = {
    total,
    eligible: total - excluded,
    queued: n("queued") + n("pending"),
    sending: n("sending"),
    submitted: n("submitted") + n("sent") + n("delivered") + n("read") + failedAfterAccept,
    sent: n("sent") + n("delivered") + n("read"),
    delivered: n("delivered") + n("read"),
    read: n("read"),
    failed: n("failed"),
    excluded,
    cancelled: n("cancelled"),
    unconfirmed: n("unconfirmed"),
  };
  const handled = stats.submitted + stats.failed + stats.unconfirmed + stats.cancelled;
  const progressPercent = stats.eligible > 0 ? Math.round((handled / stats.eligible) * 1000) / 10 : 0;
  return {
    campaign: { _id: campaign._id, name: campaign.name, status: campaign.status, messageType: campaign.messageType, scheduledAt: campaign.scheduledAt, startedAt: campaign.startedAt, completedAt: campaign.completedAt, pauseReason: campaign.pauseReason, lastError: campaign.lastError, throttle: campaign.throttle, settings: campaign.settings, audience: campaign.audience },
    stats,
    byStatus: by,
    progressPercent,
    schedule: await ScheduledCampaign.findOne({ campaignId: oid(id) }).select("scheduledFor timezone scheduledLocal status attempts lastError heldAt").lean(),
    displayTimezone: displayTimezone(),
    worker: await getWorkerHealth(),
  };
}

export async function listCampaignRecipients(id, { page, limit, status, search } = {}) {
  await load(id);
  const filter = { campaignId: oid(id) };
  if (status) filter.status = status;
  if (search) {
    const rx = { $regex: escapeRegex(String(search).trim()), $options: "i" };
    filter.$or = [{ phoneNumber: rx }, { contactName: rx }];
  }
  return paginate(CampaignRecipient, filter, { page, limit, sort: { _id: 1 }, select: "contactId contactName phoneNumber status excludedReason messageId attempts errorCode errorMessage errorCategory submittedAt sentAt deliveredAt readAt failedAt nextAttemptAt" });
}
