import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { paginate } from "../lib/db/paginate.js";
import { badRequest, conflict, notFound } from "../lib/errors.js";
import { displayTimezone, isValidTimezone, localToUtc, utcToLocalInput } from "../lib/utils/timezone.js";
import { Campaign, ScheduledCampaign } from "../models/index.js";
import { logActivity } from "./activityService.js";

/**
 * Scheduling. A schedule is a persistent job (ScheduledCampaign) that holds the send time as a UTC instant.
 *
 *   admin confirms with a time  ->  campaign "scheduled" + job "pending"
 *   scheduler worker, at/after the time:  claim job (atomic, with a lease)  ->  campaign "queued"  ->  job "completed"
 *   campaign worker:  picks up "queued" campaigns. It never touches a campaign that is still "scheduled".
 *
 * Several scheduler processes may run at once. The claim is one atomic update, and the campaign move is conditional on
 * status "scheduled", so a campaign can be started once, never twice.
 */

const LEASE_MS = () => Number(process.env.SCHEDULER_LEASE_MS) || 60_000;
const BACKOFF_BASE_MS = () => Number(process.env.SCHEDULER_BACKOFF_BASE_MS) || 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;

const oid = (id) => {
  if (!mongoose.isValidObjectId(id)) throw badRequest("Invalid campaign ID");
  return new mongoose.Types.ObjectId(String(id));
};

/**
 * What the admin typed -> the UTC instant. Accepts { scheduleLocal: "2026-12-10T10:00", timezone } (preferred)
 * or { scheduleAt: ISO string with offset }. Always in the future.
 */
export function resolveScheduleInput({ scheduleLocal, scheduleAt, timezone } = {}, now = new Date()) {
  const zone = timezone || displayTimezone();
  if (!isValidTimezone(zone)) throw badRequest("Unknown timezone", { timezone: "Choose a valid timezone such as Asia/Kolkata" });
  let when = null;
  let local = null;
  if (scheduleLocal) {
    when = localToUtc(scheduleLocal, zone);
    if (!when) throw badRequest("That date and time is not valid in the chosen timezone (it may fall in a daylight-saving gap)", { scheduleLocal: "Check the date and time" });
    local = scheduleLocal;
  } else if (scheduleAt) {
    when = new Date(scheduleAt);
    if (Number.isNaN(when.getTime())) throw badRequest("Invalid send time", { scheduleAt: "Invalid date" });
    local = utcToLocalInput(when, zone);
  } else {
    throw badRequest("Choose a send date and time", { scheduleLocal: "Required" });
  }
  if (when.getTime() <= now.getTime() + 1000) throw badRequest("Choose a send time in the future", { scheduleLocal: "Must be in the future" });
  return { when, zone, local };
}

/** Creates (or re-arms) the one job of a campaign. Refuses while a scheduler is processing it. */
export async function upsertSchedule(campaignId, { when, zone, local }) {
  await connectDB();
  const existing = await ScheduledCampaign.findOne({ campaignId: oid(campaignId) }).lean();
  if (existing?.status === "processing") throw conflict("This schedule is being processed right now");
  return ScheduledCampaign.findOneAndUpdate(
    { campaignId: oid(campaignId), status: { $ne: "processing" } },
    { $set: { scheduledFor: when, timezone: zone, scheduledLocal: local, status: "pending", lockedAt: null, leaseUntil: null, nextAttemptAt: null, attempts: 0, heldAt: null, completedAt: null }, $unset: { lockedBy: 1, lastError: 1 } },
    { upsert: true, returnDocument: "after" },
  ).lean();
}

/** Admin-facing list: schedules with campaign name, size and the time in the schedule's own zone and the display zone. */
export async function listSchedules({ page, limit, status = "pending,processing" } = {}) {
  await connectDB();
  const statuses = String(status).split(",").map((s) => s.trim()).filter(Boolean);
  const filter = statuses.length ? { status: { $in: statuses } } : {};
  const result = await paginate(ScheduledCampaign, filter, { page, limit, sort: { scheduledFor: 1 }, populate: { path: "campaignId", select: "name status eligibleCount totalRecipients messageType confirmedAt" } });
  return { ...result, displayTimezone: displayTimezone() };
}
export const listScheduled = (args = {}) => listSchedules({ status: "pending", ...args });

/**
 * Atomically claims ONE due job. Only a pending job whose time has come (and whose retry delay is over) can be claimed,
 * and the claim carries a lease so a crashed scheduler cannot hold it forever.
 */
export async function claimNextDue(workerId = "scheduler", now = new Date()) {
  await connectDB();
  return ScheduledCampaign.findOneAndUpdate(
    { status: "pending", scheduledFor: { $lte: now }, $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
    { $set: { status: "processing", lockedAt: now, lockedBy: workerId, leaseUntil: new Date(now.getTime() + LEASE_MS()) }, $inc: { attempts: 1 } },
    { sort: { scheduledFor: 1 }, returnDocument: "after" },
  ).lean();
}

export async function completeScheduled(id, now = new Date()) {
  await connectDB();
  return ScheduledCampaign.findOneAndUpdate({ _id: id, status: "processing" }, { $set: { status: "completed", completedAt: now }, $unset: { leaseUntil: 1, lastError: 1 } }, { returnDocument: "after" }).lean();
}

/** Permanent failure (no retry): the campaign is not in a state that can be started. */
export async function failScheduled(id, message) {
  await connectDB();
  return ScheduledCampaign.findOneAndUpdate({ _id: id }, { $set: { status: "failed", lastError: String(message).slice(0, 500) }, $unset: { leaseUntil: 1 } }, { returnDocument: "after" }).lean();
}

/**
 * Retry policy for temporary problems (database hiccup while starting the campaign): exponential backoff, at most
 * `maxAttempts` claims, then the job fails and an activity entry tells the admin.
 */
export async function releaseForRetry(job, error, now = new Date()) {
  await connectDB();
  const message = String(error?.message ?? error).slice(0, 500);
  if (job.attempts >= (job.maxAttempts ?? 3)) {
    await failScheduled(job._id, `Gave up after ${job.attempts} attempts: ${message}`);
    await Campaign.updateOne({ _id: job.campaignId, status: "scheduled" }, { $set: { lastError: `Could not start at the scheduled time: ${message}`.slice(0, 300) } });
    await logActivity({ action: "schedule.failed", entityType: "campaign", entityId: job.campaignId, description: `Scheduled start failed after ${job.attempts} attempts: ${message}`.slice(0, 290), tone: "danger" });
    return "failed";
  }
  const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS() * 2 ** (job.attempts - 1));
  await ScheduledCampaign.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "pending", nextAttemptAt: new Date(now.getTime() + delay), lastError: message }, $unset: { leaseUntil: 1, lockedBy: 1 } });
  return "retry";
}

/**
 * Crash recovery: a job still "processing" after its lease ran out belongs to a scheduler that died. It goes back to
 * pending (the next claim counts as another attempt) or fails when its attempts are used up.
 */
export async function recoverStaleSchedules({ now = new Date() } = {}) {
  await connectDB();
  const stale = await ScheduledCampaign.find({ status: "processing", leaseUntil: { $lt: now } }).lean();
  let recovered = 0;
  for (const job of stale) {
    const out = await releaseForRetry(job, "The scheduler stopped while starting this campaign", now);
    if (out) recovered += 1;
  }
  return { recovered };
}

/** Moves ONE claimed job's campaign from "scheduled" to "queued". Conditional, so it can happen at most once. */
async function startDueCampaign(job, now) {
  const campaign = await Campaign.findById(job.campaignId).lean();
  if (!campaign) return { outcome: "failed", reason: "Campaign not found" };
  if (!campaign.confirmedAt) return { outcome: "failed", reason: "The campaign was never confirmed, so it is not sent" };
  if (campaign.status !== "scheduled") return { outcome: "failed", reason: `The campaign is ${campaign.status}, not scheduled` };
  // Never before the scheduled time, whatever the clock of the worker says about the job.
  if (job.scheduledFor.getTime() > now.getTime()) return { outcome: "early" };
  const moved = await Campaign.updateOne({ _id: campaign._id, status: "scheduled", confirmedAt: { $ne: null } }, { $set: { status: "queued" } });
  return moved.modifiedCount ? { outcome: "started", campaign } : { outcome: "failed", reason: "The campaign changed while it was being started" };
}

/** One pass of the scheduler: starts every campaign that is due. Returns what happened. */
export async function processDueSchedules({ workerId = "scheduler", now = new Date(), max = 50 } = {}) {
  await connectDB();
  const summary = { started: 0, failed: 0, retried: 0 };
  for (let i = 0; i < max; i++) {
    const job = await claimNextDue(workerId, now);
    if (!job) break;
    try {
      const result = await startDueCampaign(job, now);
      if (result.outcome === "started") {
        await completeScheduled(job._id, now);
        summary.started += 1;
        await logActivity({ action: "campaign.schedule_due", entityType: "campaign", entityId: job.campaignId, description: `Scheduled campaign "${result.campaign.name}" started`, tone: "info" });
      } else if (result.outcome === "early") {
        await ScheduledCampaign.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "pending" }, $unset: { leaseUntil: 1, lockedBy: 1 }, $inc: { attempts: -1 } });
      } else {
        await failScheduled(job._id, result.reason);
        summary.failed += 1;
      }
    } catch (error) {
      console.error(`[scheduler] could not start campaign ${job.campaignId}: ${error.message}`);
      const out = await releaseForRetry(job, error, now);
      summary[out === "failed" ? "failed" : "retried"] += 1;
    }
  }
  return summary;
}

/** Everything one scheduler tick does. */
export async function runSchedulerTick({ workerId = "scheduler", now = new Date() } = {}) {
  const recovered = await recoverStaleSchedules({ now });
  const due = await processDueSchedules({ workerId, now });
  return { ...recovered, ...due };
}

/** Edit a PENDING schedule (time and/or timezone). Not possible while a scheduler is processing it or after it started. */
export async function updateSchedule(campaignId, input, ctx = {}) {
  await connectDB();
  const campaign = await Campaign.findById(oid(campaignId)).lean();
  if (!campaign) throw notFound("Campaign");
  if (campaign.status !== "scheduled") throw conflict(`Only a scheduled campaign can be rescheduled (this one is ${campaign.status})`);
  const current = await ScheduledCampaign.findOne({ campaignId: campaign._id }).lean();
  if (!current) throw notFound("Schedule");
  const next = resolveScheduleInput({ scheduleLocal: input.scheduleLocal, scheduleAt: input.scheduleAt, timezone: input.timezone ?? current.timezone });
  const job = await ScheduledCampaign.findOneAndUpdate(
    { campaignId: campaign._id, status: "pending" },
    { $set: { scheduledFor: next.when, timezone: next.zone, scheduledLocal: next.local, nextAttemptAt: null, attempts: 0 }, $unset: { lastError: 1 } },
    { returnDocument: "after" },
  ).lean();
  if (!job) throw conflict("This schedule can no longer be edited: it is being started or has finished");
  await Campaign.updateOne({ _id: campaign._id, status: "scheduled" }, { $set: { scheduledAt: next.when } });
  await logActivity({ actorId: ctx.actorId, action: "campaign.rescheduled", entityType: "campaign", entityId: campaign._id, description: `Campaign "${campaign.name}" rescheduled to ${next.local} ${next.zone}`, tone: "info", ipAddress: ctx.ip });
  return job;
}
