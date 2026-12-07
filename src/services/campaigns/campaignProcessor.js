import { connectDB } from "../../lib/db/connect.js";
import { AMBIGUOUS_PAUSE_AFTER, HARD_FAILURE_PAUSE_AFTER } from "../../lib/campaigns/constants.js";
import { Campaign, Contact } from "../../models/index.js";
import { refreshCounters } from "../campaignService.js";
import { applyPendingStatuses } from "../recipientService.js";
import { logActivity } from "../activityService.js";
import { claimNextRecipient, markExcluded, markSubmitStarted, markSubmitted, nextWakeTime, queueCounts, releaseUnsent } from "./campaignQueue.js";
import { CampaignSetupError, buildRunContext, prepareMessage, recordSubmission, refreshMedia, submitMessage } from "./messageDispatcher.js";
import { ACTIONS, handleSubmitFailure } from "./retryManager.js";
import { dailyHeadroom, fetchAccountLimits, resolveSettings } from "./campaignLimits.js";
import { autoPauseCampaign } from "./campaignController.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const num = (name, fallback) => (Number.isFinite(Number(process.env[name])) && process.env[name] !== undefined && process.env[name] !== "" ? Number(process.env[name]) : fallback);
const STATS_EVERY_MS = 1500;
const HEADROOM_EVERY_MS = 5000;
const MIN_PACING_AFTER_RATE_LIMIT_MS = 250;
const MAX_PACING_MS = 60_000;

/** Only one worker runs a campaign at a time. The lease expires by itself if the worker dies. */
async function acquireRunner(campaignId, workerId, leaseMs, { ignoreThrottle = false } = {}) {
  const now = new Date();
  const free = { $or: [{ "runner.leaseUntil": { $exists: false } }, { "runner.leaseUntil": null }, { "runner.leaseUntil": { $lt: now } }, { "runner.workerId": workerId }] };
  const due = ignoreThrottle ? {} : { $or: [{ "throttle.until": { $exists: false } }, { "throttle.until": null }, { "throttle.until": { $lte: now } }] };
  // Defence in depth: a campaign with a send time in the future is never processed, whatever its status says.
  const notBefore = { $or: [{ scheduledAt: { $exists: false } }, { scheduledAt: null }, { scheduledAt: { $lte: now } }] };
  const campaign = await Campaign.findOneAndUpdate(
    { _id: campaignId, status: { $in: ["queued", "running"] }, $and: [free, due, notBefore] },
    { $set: { status: "running", "runner.workerId": workerId, "runner.leaseUntil": new Date(now.getTime() + leaseMs) }, $unset: { "throttle.until": 1, "throttle.reason": 1 } },
    { returnDocument: "after" },
  ).lean();
  if (campaign && !campaign.startedAt) await Campaign.updateOne({ _id: campaignId, startedAt: null }, { $set: { startedAt: new Date() } });
  return campaign;
}

const releaseRunner = (campaignId, workerId, extra = {}) => Campaign.updateOne({ _id: campaignId, "runner.workerId": workerId }, { ...extra, $unset: { runner: 1 } });

/**
 * Runs one campaign until it completes, is paused/cancelled, has to wait (retry backoff, daily limit) or hits a problem.
 *
 *  - `concurrency` lanes work in parallel, but dispatch STARTS are spaced at least `pacingMs` apart across all lanes.
 *  - A rate-limit answer from Meta doubles the pacing and cools every lane down; successes slowly give the speed back.
 *  - Pause and cancel are noticed between messages (a message already being submitted always finishes).
 *  - Returns { outcome: "completed" | "waiting" | "paused" | "cancelled" | "skipped", wakeAt?, counts }.
 */
export async function processCampaign(campaignId, { workerId = "worker", hooks = {}, signal, ignoreThrottle = false } = {}) {
  await connectDB();
  const leaseMs = num("CAMPAIGN_LEASE_MS", 90_000);
  const statusCheckMs = num("CAMPAIGN_STATUS_CHECK_MS", 1000);

  const campaign = await acquireRunner(campaignId, workerId, leaseMs, { ignoreThrottle });
  if (!campaign) return { outcome: "skipped" };

  const settings = resolveSettings(campaign);
  let ctx;
  try {
    ctx = await buildRunContext(campaign);
  } catch (error) {
    if (error instanceof CampaignSetupError || error?.code === "WHATSAPP_NOT_CONFIGURED") {
      await autoPauseCampaign(campaignId, error.message);
      return { outcome: "paused", reason: error.message };
    }
    await releaseRunner(campaignId, workerId);
    throw error;
  }

  const state = {
    stop: false,
    outcome: null,
    wake: null,
    wakeReason: null,
    pacingMs: Math.max(settings.pacingMs, Number(campaign.throttle?.currentPacingMs) || 0),
    nextSlotAt: 0,
    cooldownUntil: 0,
    lastCheckAt: 0,
    lastStatsAt: 0,
    consecutiveHard: 0,
    consecutiveAmbiguous: 0,
    successStreak: 0,
    dbErrors: 0,
    headroom: null,
    headroomAt: 0,
    reserved: 0,
    counts: { submitted: 0, failed: 0, excluded: 0, retried: 0, unconfirmed: 0 },
  };
  const accountLimits = ctx.messageType === "template" ? await fetchAccountLimits() : null;

  const stopWith = (outcome, extra = {}) => {
    if (state.stop) return;
    state.stop = true;
    state.outcome = outcome;
    Object.assign(state, extra);
  };

  /** Pause / cancel / lost lease are noticed here. Also renews this worker's lease on the campaign. */
  async function checkpoint() {
    if (state.stop || signal?.aborted) return false;
    const now = Date.now();
    if (state.lastCheckAt && now - state.lastCheckAt < statusCheckMs) return true;
    state.lastCheckAt = now;
    const alive = await Campaign.updateOne({ _id: campaignId, status: "running", "runner.workerId": workerId }, { $set: { "runner.leaseUntil": new Date(now + leaseMs) } });
    if (alive.matchedCount) return true;
    const current = await Campaign.findById(campaignId).select("status").lean();
    stopWith(current?.status ?? "gone");
    return false;
  }

  /** Global pacing: dispatch starts, across all lanes, are at least pacingMs apart. */
  let slotChain = Promise.resolve();
  const takeSlot = () => {
    const turn = slotChain.then(async () => {
      const wait = Math.max(state.nextSlotAt, state.cooldownUntil) - Date.now();
      if (wait > 0) await sleep(wait);
      state.nextSlotAt = Date.now() + state.pacingMs;
    });
    slotChain = turn.catch(() => {});
    return turn;
  };

  /** Daily messaging limit (template messages to distinct people in 24 hours). Waits instead of sending past it. */
  async function capAllows() {
    if (ctx.messageType !== "template") return true;
    const now = Date.now();
    if (!state.headroom || now - state.headroomAt > HEADROOM_EVERY_MS || state.headroom.headroom - state.reserved <= 0) {
      state.headroom = await dailyHeadroom({ limits: accountLimits });
      state.headroomAt = now;
      state.reserved = 0;
    }
    if (state.headroom.cap == null) return true;
    if (state.headroom.headroom - state.reserved <= 0) {
      stopWith("waiting", { wake: state.headroom.resumeAt ?? new Date(Date.now() + 10 * 60_000), wakeReason: `Daily messaging limit reached (${state.headroom.used} of ${state.headroom.cap}, ${state.headroom.source === "manual" ? "your setting" : "reported by Meta"}). Sending continues when it frees up.` });
      return false;
    }
    state.reserved += 1;
    return true;
  }

  async function slowDown(retryAfterMs) {
    state.pacingMs = Math.min(MAX_PACING_MS, Math.max(MIN_PACING_AFTER_RATE_LIMIT_MS, state.pacingMs * 2));
    state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + Math.max(retryAfterMs || 0, state.pacingMs));
    state.successStreak = 0;
    await Campaign.updateOne({ _id: campaignId }, { $set: { "throttle.currentPacingMs": state.pacingMs, "throttle.reason": "Slowed down after a rate-limit response from WhatsApp" } });
  }

  async function maybeRefreshStats(force = false) {
    if (!force && Date.now() - state.lastStatsAt < STATS_EVERY_MS) return;
    state.lastStatsAt = Date.now();
    await refreshCounters(campaignId);
  }

  async function onFailure(recipient, error) {
    const result = await handleSubmitFailure({ recipient, error, maxAttempts: settings.maxAttempts });
    switch (result.action) {
      case ACTIONS.AMBIGUOUS:
        state.counts.unconfirmed += 1;
        state.consecutiveAmbiguous += 1;
        state.successStreak = 0;
        if (state.consecutiveAmbiguous >= AMBIGUOUS_PAUSE_AFTER) {
          stopWith("paused", { pauseReason: `${state.consecutiveAmbiguous} requests in a row ended without a clear answer from WhatsApp (timeouts or dropped connections). Check the connection and Meta's status, then resume. The affected messages are marked Unconfirmed and are not sent again automatically.` });
        }
        break;
      case ACTIONS.PAUSE:
        stopWith("paused", { pauseReason: result.reason });
        break;
      case ACTIONS.RETRY:
        state.counts.retried += 1;
        state.wake = state.wake ? Math.min(state.wake, Date.now() + result.delayMs) : Date.now() + result.delayMs;
        state.wakeReason = "Waiting to retry after a temporary error from WhatsApp";
        if (result.slowDown) await slowDown(error.retryAfterMs);
        break;
      default: // fail, or retries exhausted
        state.counts.failed += 1;
        state.consecutiveHard += 1;
        if (result.slowDown) await slowDown(error.retryAfterMs);
        if (state.consecutiveHard >= HARD_FAILURE_PAUSE_AFTER) stopWith("paused", { pauseReason: `${state.consecutiveHard} messages in a row failed. Last reason: ${result.reason}. Fix the cause, then resume.` });
    }
  }

  async function handle(recipient) {
    const contact = await Contact.findById(recipient.contactId).lean();
    const prepared = await prepareMessage(ctx, contact);
    if (!prepared.ok) {
      await markExcluded(recipient, prepared.reason);
      state.counts.excluded += 1;
      return;
    }
    try {
      await refreshMedia(ctx);
    } catch (error) {
      await releaseUnsent(recipient);
      stopWith("paused", { pauseReason: error.message });
      return;
    }
    await hooks.beforeSubmit?.({ recipient });
    // Point of no return. If this does not succeed, another worker owns the recipient: do not send.
    const started = await markSubmitStarted(recipient);
    if (!started) return;
    let accepted;
    try {
      accepted = await submitMessage(ctx, started, prepared.message);
    } catch (error) {
      await onFailure(started, error);
      return;
    }
    const at = new Date();
    try {
      await markSubmitted(started, { messageId: accepted.messageId, waId: accepted.waId, at });
      await recordSubmission(ctx, started, { messageId: accepted.messageId, at });
      await applyPendingStatuses(accepted.messageId);
    } catch (error) {
      // Meta accepted it but we could not write that down. The row stays "sending" with submitStartedAt set, so crash recovery
      // marks it "unconfirmed" (never "queued"), and a status webhook with our callback data repairs it.
      console.error("[campaign] accepted by WhatsApp but could not be recorded:", error.message);
      state.dbErrors += 1;
      if (state.dbErrors >= 3) stopWith("paused", { pauseReason: "The database is not accepting writes. Sending paused so no message is sent without being recorded." });
      return;
    }
    state.counts.submitted += 1;
    state.consecutiveHard = 0;
    state.consecutiveAmbiguous = 0;
    state.successStreak += 1;
    // Give the speed back slowly (25% every 50 successes) until the configured pacing is reached again.
    if (state.pacingMs > settings.pacingMs && state.successStreak % 50 === 0) state.pacingMs = Math.max(settings.pacingMs, Math.round(state.pacingMs * 0.75));
    await hooks.afterSubmit?.({ recipient: started, messageId: accepted.messageId });
  }

  async function lane() {
    while (!state.stop) {
      if (!(await checkpoint())) return;
      await takeSlot();
      if (state.stop || !(await checkpoint())) return;
      if (!(await capAllows())) return;
      const recipient = await claimNextRecipient(campaignId, { workerId, leaseMs });
      if (!recipient) {
        if (ctx.messageType === "template") state.reserved = Math.max(0, state.reserved - 1);
        return;
      }
      try {
        await handle(recipient);
      } catch (error) {
        // Unexpected problem before the request was made. The recipient goes back to the queue; the run stops.
        console.error("[campaign] unexpected error while processing a recipient:", error.message);
        await releaseUnsent(recipient);
        stopWith("paused", { pauseReason: `Unexpected error: ${error.message}`.slice(0, 280) });
      }
      await maybeRefreshStats();
    }
  }

  await Promise.all(Array.from({ length: settings.concurrency }, () => lane()));
  await maybeRefreshStats(true);

  // Shutdown requested: hand the campaign back at once (the message being submitted has finished) so another worker can continue.
  if (signal?.aborted && !state.outcome) {
    await releaseRunner(campaignId, workerId);
    return { outcome: "interrupted", counts: state.counts };
  }

  // ---- Decide how this run ended --------------------------------------------------------------------------------------
  if (state.outcome === "paused") {
    await autoPauseCampaign(campaignId, state.pauseReason || "Paused");
    return { outcome: "paused", reason: state.pauseReason, counts: state.counts };
  }
  if (state.outcome && !["waiting"].includes(state.outcome)) {
    // cancelled / paused by the admin / lost the lease: whoever changed the status owns the next step
    await releaseRunner(campaignId, workerId);
    return { outcome: state.outcome === "running" ? "skipped" : state.outcome, counts: state.counts };
  }
  const counts = await queueCounts(campaignId);
  const waiting = (counts.queued || 0) > 0 || (counts.sending || 0) > 0;
  if (!waiting) {
    await Campaign.updateOne({ _id: campaignId, status: "running" }, { $set: { status: "completed", completedAt: new Date() }, $unset: { runner: 1, "throttle.until": 1, "throttle.reason": 1 } });
    await refreshCounters(campaignId);
    await logActivity({ action: "campaign.completed", entityType: "campaign", entityId: campaignId, description: `Campaign "${campaign.name}" finished: ${state.counts.submitted} submitted in this run`, tone: "success" });
    return { outcome: "completed", counts: state.counts };
  }
  const wakeAt = state.wake ? new Date(state.wake) : state.outcome === "waiting" ? new Date(state.wake) : (await nextWakeTime(campaignId)) ?? new Date(Date.now() + 10_000);
  await releaseRunner(campaignId, workerId, { $set: { "throttle.until": wakeAt, "throttle.reason": state.wakeReason || "Waiting to retry", "throttle.currentPacingMs": state.pacingMs } });
  return { outcome: "waiting", wakeAt, reason: state.wakeReason, counts: state.counts };
}
