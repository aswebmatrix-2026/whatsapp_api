import { connectDB } from "../lib/db/connect.js";
import { paginate, parseSort } from "../lib/db/paginate.js";
import { badRequest, notFound } from "../lib/errors.js";
import { WebhookEvent } from "../models/index.js";

/** A delivery is retried (Meta also retries) until it succeeds or this many attempts have been made. */
export const MAX_ATTEMPTS = 5;
/** A claim older than this belongs to a worker that stopped, so another worker may take the delivery over. */
export const CLAIM_STALE_MS = 2 * 60_000;

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/** Stores a raw webhook. A repeated `eventKey` is reported as a duplicate instead of throwing. */
export async function storeEvent({ eventType, eventKey, payload, signatureValid = false }) {
  await connectDB();
  try {
    const event = await WebhookEvent.create({ eventType, eventKey, payload, signatureValid });
    return { duplicate: false, event: event.toObject() };
  } catch (error) {
    if (error?.code === 11000) return { duplicate: true, event: null };
    throw error;
  }
}

/**
 * Starts processing one delivery. The first arrival is stored and claimed. A repeat is looked up by `eventKey`:
 *  - "new"    first time we see this delivery: process it.
 *  - "retry"  an earlier attempt failed or its worker stopped: this call has claimed it and must process it.
 *  - "done"   already applied (or given up after MAX_ATTEMPTS): acknowledge and do nothing.
 *  - "busy"   another worker is processing it right now: answer with a retryable status.
 * Only one worker can hold a delivery at a time (atomic claim), so concurrent retries never apply it twice.
 */
export async function beginDelivery({ eventType, eventKey, payload, items = [], signatureValid = true }) {
  await connectDB();
  const now = new Date();
  try {
    const event = await WebhookEvent.create({ eventType, eventKey, payload, items, signatureValid, attempts: 1, processingStartedAt: now });
    return { state: "new", event: event.toObject() };
  } catch (error) {
    if (error?.code !== 11000) throw error;
  }

  const existing = await WebhookEvent.findOne({ eventKey }).lean();
  if (!existing) return { state: "busy", event: null };
  if (existing.processed) return { state: "done", event: existing };

  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);
  const idle = !existing.processingStartedAt || existing.processingStartedAt < staleBefore;
  if (!idle) return { state: "busy", event: existing };

  if ((existing.attempts ?? 0) >= MAX_ATTEMPTS) {
    // The last attempt ended without a result (for example, the worker stopped). Stop retrying.
    const finished = await WebhookEvent.findOneAndUpdate(
      { _id: existing._id, processed: false },
      { $set: { processed: true, processedAt: now, processingStartedAt: null, processingError: existing.processingError || `Stopped after ${MAX_ATTEMPTS} attempts` } },
      { returnDocument: "after" },
    ).lean();
    return { state: "done", event: finished || existing };
  }

  const claimed = await WebhookEvent.findOneAndUpdate(
    { _id: existing._id, processed: false, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ processingStartedAt: null }, { processingStartedAt: { $lt: staleBefore } }] },
    { $inc: { attempts: 1 }, $set: { processingStartedAt: now } },
    { returnDocument: "after" },
  ).lean();
  if (claimed) return { state: "retry", event: claimed };

  // Lost the race to another worker, or it finished between our read and our claim.
  const fresh = await WebhookEvent.findById(existing._id).lean();
  return fresh?.processed ? { state: "done", event: fresh } : { state: "busy", event: fresh };
}

/**
 * Records the outcome of one attempt.
 *  - success: the delivery is marked processed and the error is cleared.
 *  - failure with attempts left: it stays unprocessed, so the next delivery or retry will try again.
 *  - failure after MAX_ATTEMPTS: it is marked processed with the error, so the failure stays visible and is not retried forever.
 * Returns { finalFailure } so the caller knows whether to ask Meta to retry.
 */
export async function finishDelivery(id, { error } = {}) {
  await connectDB();
  const now = new Date();
  if (!error) {
    await WebhookEvent.updateOne({ _id: id }, { $set: { processed: true, processedAt: now, processingStartedAt: null }, $unset: { processingError: 1 } });
    return { finalFailure: false };
  }
  const event = await WebhookEvent.findById(id).select("attempts").lean();
  const giveUp = (event?.attempts ?? 0) >= MAX_ATTEMPTS;
  const set = { processed: giveUp, processingStartedAt: null, processingError: String(error).replace(CONTROL_CHARS, " ").slice(0, 500) };
  if (giveUp) set.processedAt = now;
  await WebhookEvent.updateOne({ _id: id }, { $set: set });
  return { finalFailure: giveUp };
}

export async function markProcessed(id, error) {
  await connectDB();
  const set = error ? { processed: true, processedAt: new Date(), processingError: String(error).slice(0, 500) } : { processed: true, processedAt: new Date() };
  return WebhookEvent.findByIdAndUpdate(id, { $set: set }, { returnDocument: "after" }).lean();
}

export async function listUnprocessed({ page, limit } = {}) {
  await connectDB();
  return paginate(WebhookEvent, { processed: false, signatureValid: true }, { page, limit, sort: { receivedAt: 1 } });
}

/** Human-readable state of one delivery, derived from its stored fields. */
export function processingStatusOf(event) {
  if (event.processed) return event.processingError ? "failed" : "processed";
  return event.processingError ? "retrying" : "processing";
}

const STATUS_FILTERS = {
  processed: { processed: true, processingError: { $exists: false } },
  failed: { processed: true, processingError: { $exists: true } },
  retrying: { processed: false, processingError: { $exists: true } },
  processing: { processed: false, processingError: { $exists: false } },
};
export const EVENT_STATUS_FILTERS = ["all", ...Object.keys(STATUS_FILTERS)];

/** One row for the admin event log. Shows the first message and number in the delivery; `itemCount` says how many there are. */
export function toEventRow(event) {
  const items = event.items || [];
  const withId = items.find((i) => i.messageId);
  const withNumber = items.find((i) => i.phoneNumber);
  const first = withId || items[0] || {};
  return {
    id: String(event._id),
    eventType: event.eventType,
    receivedAt: event.receivedAt,
    eventTimestamp: first.at ?? event.receivedAt,
    messageId: withId?.messageId ?? null,
    contactNumber: withNumber?.phoneNumber ?? null,
    itemCount: items.length,
    processingStatus: processingStatusOf(event),
    attempts: event.attempts ?? 0,
    processingError: event.processingError ?? null,
    processedAt: event.processedAt ?? null,
  };
}

/** Admin event log. Filters: status, eventType, contact phone number, message id. The raw payload is not included. */
export async function listEvents({ page, limit, status = "all", eventType, phone, messageId, sort } = {}) {
  await connectDB();
  const filter = {};
  if (status !== "all") {
    if (!STATUS_FILTERS[status]) throw badRequest("status must be one of: all, processed, failed, retrying, processing");
    Object.assign(filter, STATUS_FILTERS[status]);
  }
  if (eventType) filter.eventType = String(eventType).slice(0, 80);
  if (phone) filter["items.phoneNumber"] = String(phone).replace(/\D/g, "").slice(0, 25);
  if (messageId) filter["items.messageId"] = String(messageId).replace(CONTROL_CHARS, "").slice(0, 200);
  const result = await paginate(WebhookEvent, filter, { page, limit, sort: parseSort(sort, ["receivedAt"], { receivedAt: -1 }), select: "-payload" });
  return { items: result.items.map(toEventRow), pagination: result.pagination };
}

/** One delivery with its (already redacted) payload, for the detail view. */
export async function getEvent(id) {
  await connectDB();
  const event = await WebhookEvent.findById(id).lean();
  if (!event) throw notFound("Webhook event");
  return { ...toEventRow(event), items: event.items || [], payload: event.payload };
}
