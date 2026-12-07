import { connectDB } from "../../lib/db/connect.js";
import { AppError } from "../../lib/errors.js";
import { CampaignRecipient } from "../../models/index.js";
import { WhatsAppApiError } from "../whatsapp/errors.js";
import { markFailed, markUnconfirmed, releaseUnsent, requeueForRetry } from "./campaignQueue.js";
import { backoffSettings } from "./campaignLimits.js";

/**
 * What to do when sending fails. The first question is always "can we be SURE Meta did not accept the message?"
 *
 *   ambiguous  timeout, dropped connection, 5xx without an error body, or a crash. The first request may already have been
 *              accepted, so retrying could message the person twice. Status becomes "unconfirmed" and a human decides; a
 *              status webhook that carries our callback data repairs it automatically.
 *   retry      Meta ANSWERED with a temporary error (rate limit, maintenance, server error). The message was refused, so a
 *              retry cannot duplicate it. Exponential backoff with jitter, honouring Retry-After.
 *   pause      a problem that would hit every recipient (bad token, billing, locked account, paused template, spam rate
 *              limit). The campaign pauses instead of failing contact after contact.
 *   fail       this recipient cannot be sent to (not on WhatsApp, not in the allowed list, per-user marketing limit ...).
 */
export const ACTIONS = { RETRY: "retry", FAIL: "fail", PAUSE: "pause", AMBIGUOUS: "ambiguous" };

// Codes that affect the whole account / template, so continuing would only repeat the failure.
const PAUSE_CODES = new Set([190, 102, 104, 10, 368, 131031, 131042, 131048, 132001, 132015, 132016, 133004, 133005, 133006, 133010, 133015]);
const PAUSE_CATEGORIES = new Set(["auth", "permission", "billing", "account"]);
// Temporary: throughput (130429), WABA/app API limits (80007, 4, 17, 32, 613), per-pair limit (131056), maintenance (131057), Meta-side errors.
const RETRY_CODES = new Set([130429, 80007, 4, 17, 32, 613, 131056, 131057, 1, 2, 131000, 133000, 135000]);
// These mean "you are sending too fast overall": the whole campaign slows down, not just this recipient.
const SLOW_DOWN_CODES = new Set([130429, 80007, 4, 17, 32, 613]);
// Meta documents a pause before retrying these.
const MIN_DELAY_MS = { 131057: 60_000, 131056: 10_000 };

export function classifyFailure(error) {
  if (error instanceof WhatsAppApiError) {
    const code = error.whatsappCode;
    const base = { code: error.safe.errorCode, message: error.message, category: error.category };
    if (error.ambiguous) return { action: ACTIONS.AMBIGUOUS, ...base };
    if (PAUSE_CODES.has(code) || PAUSE_CATEGORIES.has(error.category)) return { action: ACTIONS.PAUSE, ...base };
    if (RETRY_CODES.has(code) || error.retryable || error.category === "network") {
      return { action: ACTIONS.RETRY, ...base, slowDown: SLOW_DOWN_CODES.has(code) || (error.category === "rate_limit" && code !== 131056), minDelayMs: MIN_DELAY_MS[code] ?? 0, retryAfterMs: error.retryAfterMs || 0 };
    }
    return { action: ACTIONS.FAIL, ...base };
  }
  // A validation problem raised by our own code before anything was sent: this recipient simply cannot be sent.
  if (error instanceof AppError) return { action: ACTIONS.FAIL, code: error.code, message: error.message, category: "validation" };
  // Anything else (a bug, a database error) is unexpected AFTER the point of no return: we cannot claim it was not sent.
  return { action: ACTIONS.AMBIGUOUS, code: "INTERNAL", message: "An unexpected error happened while sending. The outcome is unknown.", category: "internal" };
}

/** base * 2^(attempt-1), capped, with jitter (50-100%), never shorter than Retry-After or the code's documented minimum. */
export function backoffDelayMs(attempt, { baseMs, maxMs, retryAfterMs = 0, minDelayMs = 0, random = Math.random } = {}) {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jittered = Math.round(exponential * (0.5 + random() * 0.5));
  return Math.max(jittered, retryAfterMs, minDelayMs);
}

/**
 * Applies the decision for one failed submission to the recipient row.
 * Returns { action, delayMs?, until?, reason? }. `action` is one of the ACTIONS plus "failed" when retries ran out.
 */
export async function handleSubmitFailure({ recipient, error, maxAttempts, now = Date.now(), random = Math.random }) {
  const verdict = classifyFailure(error);
  const fields = { errorCode: verdict.code, errorMessage: verdict.message, errorCategory: verdict.category };

  if (verdict.action === ACTIONS.AMBIGUOUS) {
    await markUnconfirmed(recipient, fields);
    return { action: ACTIONS.AMBIGUOUS, reason: verdict.message };
  }
  if (verdict.action === ACTIONS.PAUSE) {
    // Nothing was accepted, so the recipient goes back to the queue untouched and the attempt is refunded.
    await releaseUnsent(recipient, { refundAttempt: true });
    return { action: ACTIONS.PAUSE, reason: verdict.message, code: verdict.code };
  }
  if (verdict.action === ACTIONS.RETRY) {
    if (recipient.attempts >= maxAttempts) {
      await markFailed(recipient, { ...fields, errorMessage: `${verdict.message} (gave up after ${recipient.attempts} attempts)` });
      return { action: "failed", reason: verdict.message, slowDown: verdict.slowDown };
    }
    const { baseMs, maxMs } = backoffSettings();
    const delayMs = backoffDelayMs(recipient.attempts, { baseMs, maxMs, retryAfterMs: verdict.retryAfterMs, minDelayMs: verdict.minDelayMs, random });
    await requeueForRetry(recipient, { nextAttemptAt: new Date(now + delayMs), ...fields });
    return { action: ACTIONS.RETRY, delayMs, reason: verdict.message, slowDown: verdict.slowDown };
  }
  await markFailed(recipient, fields);
  return { action: ACTIONS.FAIL, reason: verdict.message };
}

/**
 * Crash recovery. A recipient stuck in "sending" with an expired lease belongs to a worker that died.
 *   - never reached the point of no return (no submitStartedAt): safe to queue again
 *   - reached it: the request may have been accepted -> "unconfirmed", NOT queued again
 */
export async function recoverStaleSending({ now = new Date() } = {}) {
  await connectDB();
  const stale = { status: "sending", leaseUntil: { $lt: now } };
  const requeued = await CampaignRecipient.updateMany({ ...stale, submitStartedAt: null }, { $set: { status: "queued" }, $unset: { leaseUntil: 1, lockedBy: 1 } });
  const unknown = await CampaignRecipient.updateMany(
    { ...stale, submitStartedAt: { $ne: null } },
    { $set: { status: "unconfirmed", errorCode: "WORKER_STOPPED", errorCategory: "internal", errorMessage: "The worker stopped while this message was being submitted. It may or may not have been accepted by WhatsApp." }, $unset: { leaseUntil: 1, lockedBy: 1 } },
  );
  return { requeued: requeued.modifiedCount, unconfirmed: unknown.modifiedCount };
}
