/**
 * Phase 11: WhatsApp webhook integration, tested against the fake Meta Graph API (mocks/graph-mock.mjs).
 * Covers: inbound content, reply context and media; duplicate and repeated deliveries; retries of failed processing;
 * the admin webhook event log; the inbox and replies within WhatsApp's rules.
 * The handshake and signature rules are covered in whatsapp.test.mjs.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { AppSetting, Contact, LoginAttempt, MessageLog, Unsubscribe, WebhookEvent } from "../../src/models/index.js";
import { eventTypesOf, extractInbound, summarizeItems } from "../../src/services/whatsapp/webhookProcessor.js";
import { beginDelivery, finishDelivery, MAX_ATTEMPTS, processingStatusOf } from "../../src/services/webhookService.js";
import { req, login, ensureTestAdmin, BASE } from "./helpers.mjs";

const GRAPH = process.env.WHATSAPP_GRAPH_BASE_URL;
const TOKEN = process.env.MOCK_WA_TOKEN;
const APP_SECRET = process.env.MOCK_WA_APP_SECRET;
const PHONE_ID = process.env.MOCK_WA_PHONE_ID;
const WABA_ID = process.env.MOCK_WA_WABA_ID;
const APP_ID = process.env.MOCK_WA_APP_ID;
const VERIFY = "verify_token_for_tests_123";

let cookie;
const api = (path, opts = {}) => req(path, { cookie, ...opts });
const put = (body) => api("/api/whatsapp/settings", { method: "PUT", body });
const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
const now = () => String(Math.floor(Date.now() / 1000));

/** Posts a webhook exactly as Meta would: the body is signed as sent. */
async function deliver(payload, { raw, signature } = {}) {
  const body = raw ?? JSON.stringify(payload);
  const res = await fetch(`${BASE}/api/webhooks/whatsapp`, { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": signature ?? sign(body) }, body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const wrap = (value, field = "messages") => ({ object: "whatsapp_business_account", entry: [{ id: WABA_ID, changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID }, ...value } }] }] });
const statusEvent = (id, status, extra = {}) => wrap({ statuses: [{ id, status, timestamp: now(), recipient_id: "919000000000", ...extra }] });
const inboundEvent = (from, id, message, name = "Ravi Kumar") => wrap({ contacts: [{ profile: { name }, wa_id: from }], messages: [{ from, id, timestamp: now(), ...message }] });

let phoneCounter = 0;
async function makeContact(extra = {}) {
  phoneCounter += 1;
  return Contact.create({ name: `Hook Tester ${phoneCounter}`, countryCode: "91", phoneNumber: `9199777${String(10000 + phoneCounter)}`, whatsappOptIn: true, optInSource: "manual", optInAt: new Date(), ...extra });
}
const openWindow = (extra = {}) => makeContact({ lastInboundAt: new Date(), ...extra });

before(async () => {
  await connectDB();
  await WebhookEvent.init(); // makes sure the unique indexes exist before the duplicate checks run
  await MessageLog.init();
  await ensureTestAdmin();
  await Promise.all([Contact, MessageLog, Unsubscribe, WebhookEvent, LoginAttempt].map((M) => M.deleteMany({})));
  await fetch(`${GRAPH}/__reset`, { method: "POST", body: "{}" });
  ({ cookie } = await login());
  const saved = await put({ appId: APP_ID, businessAccountId: WABA_ID, phoneNumberId: PHONE_ID, apiVersion: "v25.0", accessToken: TOKEN, appSecret: APP_SECRET, webhookVerifyToken: VERIFY });
  assert.equal(saved.status, 200, "WhatsApp settings saved for the tests");
});
beforeEach(() => LoginAttempt.deleteMany({})); // reply limits are per admin; start each test with a clean counter
after(() => disconnectDB());

// ---------------------------------------------------------------------------
test("unit: inbound extraction keeps text, captions, reply context and media details", () => {
  const text = extractInbound({ type: "text", id: "wamid.T", text: { body: "hi\u0007 there" }, context: { id: "wamid.OLD" } });
  assert.equal(text.content, "hi there", "control characters are removed");
  assert.equal(text.rawType, "text");
  assert.equal(text.contextMessageId, "wamid.OLD");
  assert.equal(text.media, undefined);

  const image = extractInbound({ type: "image", image: { id: "media-1", mime_type: "image/jpeg", sha256: "abc", caption: "Look at this" } });
  assert.equal(image.content, "Look at this");
  assert.equal(image.media.mediaId, "media-1");
  assert.equal(image.media.mimeType, "image/jpeg");
  assert.equal(image.media.filename, undefined);

  const doc = extractInbound({ type: "document", document: { id: "media-2", mime_type: "application/pdf", filename: "price-list.pdf" } });
  assert.equal(doc.content, undefined, "no caption, no content");
  assert.equal(doc.media.filename, "price-list.pdf");

  assert.equal(extractInbound({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "1", title: "Yes, please" } } }).content, "Yes, please");
  assert.equal(extractInbound({ type: "reaction", reaction: { emoji: "👍", message_id: "wamid.X" } }).content, "👍");
  assert.equal(extractInbound({ type: "text", text: { body: "a".repeat(9000) } }).content.length, 4096, "long text is capped");
  assert.equal(extractInbound({ type: "text", text: { body: { nested: true } } }).content, undefined, "non-text values are dropped");
  assert.equal(extractInbound({ type: "sticker", sticker: { id: "media-3", mime_type: "image/webp" } }).media.mimeType, "image/webp");
});

test("unit: event summaries list ids, numbers and times, never message text or names", () => {
  const payload = wrap({
    statuses: [{ id: "wamid.S1", status: "failed", timestamp: "1700000000", recipient_id: "919811100001", errors: [{ code: 131026 }] }],
    messages: [{ from: "919811100002", id: "wamid.M1", timestamp: "1700000100", type: "text", text: { body: "secret words" } }],
    contacts: [{ profile: { name: "Hidden Name" }, wa_id: "919811100002" }],
  });
  payload.entry[0].changes.push({ field: "message_template_status_update", value: { event: "APPROVED", message_template_name: "welcome" } });

  assert.equal(eventTypesOf(payload), "messages,message_template_status_update", "every changed field is listed");
  const items = summarizeItems(payload);
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, "status");
  assert.equal(items[0].errorCode, "131026");
  assert.equal(items[0].phoneNumber, "919811100001");
  assert.equal(items[1].kind, "message");
  assert.equal(items[1].messageId, "wamid.M1");
  assert.equal(items[2].kind, "template");
  const dump = JSON.stringify(items);
  assert.ok(!dump.includes("secret words") && !dump.includes("Hidden Name"), "no text or names in summaries");
});

test("unit: a delivery is claimed once, retried after failures, and given up after MAX_ATTEMPTS", async () => {
  await WebhookEvent.deleteMany({});
  const key = "sm-retry-1";
  const first = await beginDelivery({ eventType: "messages", eventKey: key, payload: { a: 1 } });
  assert.equal(first.state, "new");
  assert.equal((await beginDelivery({ eventType: "messages", eventKey: key, payload: { a: 1 } })).state, "busy", "a delivery in progress is not claimed twice");

  let outcome = await finishDelivery(first.event._id, { error: "database was briefly unavailable" });
  assert.equal(outcome.finalFailure, false, "one failure is not final");
  let row = await WebhookEvent.findById(first.event._id).lean();
  assert.equal(row.processed, false);
  assert.equal(processingStatusOf(row), "retrying");

  for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
    const again = await beginDelivery({ eventType: "messages", eventKey: key, payload: { a: 1 } });
    assert.equal(again.state, "retry", `attempt ${attempt} is claimed for a retry`);
    assert.equal(again.event.attempts, attempt);
    outcome = await finishDelivery(again.event._id, { error: "still failing" });
    assert.equal(outcome.finalFailure, attempt === MAX_ATTEMPTS, `final only on attempt ${MAX_ATTEMPTS}`);
  }
  row = await WebhookEvent.findById(first.event._id).lean();
  assert.equal(row.processed, true);
  assert.equal(processingStatusOf(row), "failed");
  assert.equal((await beginDelivery({ eventType: "messages", eventKey: key, payload: { a: 1 } })).state, "done", "given-up deliveries are acknowledged, not retried forever");
});

test("unit: success is final, and a claim left behind by a stopped worker can be taken over", async () => {
  const ok = await beginDelivery({ eventType: "messages", eventKey: "sm-ok-1", payload: {} });
  assert.equal((await finishDelivery(ok.event._id)).finalFailure, false);
  assert.equal((await beginDelivery({ eventType: "messages", eventKey: "sm-ok-1", payload: {} })).state, "done");

  const stuck = await beginDelivery({ eventType: "messages", eventKey: "sm-stale-1", payload: {} });
  await WebhookEvent.updateOne({ _id: stuck.event._id }, { $set: { processingStartedAt: new Date(Date.now() - 10 * 60_000) } });
  const takeover = await beginDelivery({ eventType: "messages", eventKey: "sm-stale-1", payload: {} });
  assert.equal(takeover.state, "retry", "a claim older than the stale window is taken over");
  await finishDelivery(takeover.event._id);
  assert.equal((await WebhookEvent.findById(stuck.event._id).lean()).processed, true);
});

test("unit: simultaneous first arrivals of one delivery are applied by exactly one worker", async () => {
  const results = await Promise.all(Array.from({ length: 5 }, () => beginDelivery({ eventType: "messages", eventKey: "sm-race-1", payload: {} })));
  const states = results.map((r) => r.state).sort();
  assert.equal(states.filter((s) => s === "new").length, 1, "only one worker starts it");
  assert.equal(states.filter((s) => s === "busy").length, 4, "the others are told to come back later");
  assert.equal(await WebhookEvent.countDocuments({ eventKey: "sm-race-1" }), 1);
  const winner = results.find((r) => r.state === "new");
  await finishDelivery(winner.event._id);
});

// ---------------------------------------------------------------------------
test("duplicate and repeated deliveries are applied once", async () => {
  const contact = await openWindow();
  const sent = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "Hello back" } });
  assert.equal(sent.status, 200);
  const id = sent.json.messageId;

  const body = JSON.stringify(statusEvent(id, "delivered", { timestamp: "1700000500" }));
  const first = await deliver(null, { raw: body });
  assert.equal(first.status, 200);
  assert.equal(first.json.statusUpdates, 1);
  const resent = await deliver(null, { raw: body });
  assert.equal(resent.json.duplicate, true, "Meta resends an identical body: acknowledged, not reprocessed");

  // The same status in a different batch (different body): the status is already applied, so nothing moves.
  const otherBatch = await deliver(statusEvent(id, "delivered", { timestamp: "1700000501" }));
  assert.equal(otherBatch.json.statusUpdates, 0, "a repeated status in a new batch changes nothing");
  assert.equal((await MessageLog.findOne({ messageId: id }).lean()).status, "delivered");
  assert.equal(await MessageLog.countDocuments({ messageId: id }), 1);
  assert.equal(await WebhookEvent.countDocuments({ processed: false, "items.messageId": id }), 0, "every delivery for this message finished");
});

test("inbound: text, captions, reply context and media are stored; raw events keep no text", async () => {
  const contact = await openWindow();
  const sent = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "Our catalogue is attached" } });
  const quoted = sent.json.messageId;

  const image = inboundEvent(contact.phoneNumber, "wamid.IMG1", { type: "image", image: { id: "media-987", mime_type: "image/jpeg", sha256: "deadbeef", caption: "Our new catalogue" }, context: { id: quoted } }, "Secret Profile");
  const res = await deliver(image);
  assert.equal(res.json.inbound, 1);

  const log = await MessageLog.findOne({ messageId: "wamid.IMG1" }).lean();
  assert.equal(log.direction, "inbound");
  assert.equal(log.status, "received");
  assert.equal(log.messageType, "image");
  assert.equal(log.rawType, "image");
  assert.equal(log.content, "Our new catalogue");
  assert.equal(log.media.mediaId, "media-987");
  assert.equal(log.media.mimeType, "image/jpeg");
  assert.equal(log.contextMessageId, quoted);
  assert.equal(String(log.contactId), String(contact._id));

  const event = await WebhookEvent.findOne({ "items.messageId": "wamid.IMG1" }).lean();
  const stored = JSON.stringify(event);
  assert.ok(!stored.includes("Our new catalogue") && !stored.includes("Secret Profile"), "caption and profile name are not in the raw event");
  assert.equal(event.items[0].kind, "message");
  assert.equal(event.items[0].phoneNumber, contact.phoneNumber);
});

test("event log: admin only; shows ids, numbers, status and errors; filters and detail work", async () => {
  assert.equal((await req("/api/whatsapp/webhook-events")).status, 401, "needs a session");
  assert.equal((await req("/api/whatsapp/webhook-events/507f1f77bcf86cd799439011")).status, 401);

  const contact = await openWindow();
  const sent = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "Log test" } });
  const id = sent.json.messageId;
  const failed = await deliver(statusEvent(id, "failed", { errors: [{ code: 131026, title: "Message undeliverable", message: "Message undeliverable" }] }));
  assert.equal(failed.status, 200);

  const list = await api("/api/whatsapp/webhook-events?limit=50");
  assert.equal(list.status, 200);
  const row = list.json.items.find((r) => r.messageId === id);
  assert.ok(row, "the delivery is listed with its message id");
  assert.equal(row.eventType, "messages");
  assert.equal(row.contactNumber, "919000000000", "contact number from the status");
  assert.equal(row.processingStatus, "processed");
  assert.ok(row.eventTimestamp, "event time is shown");
  assert.ok(!list.json.items.some((r) => r.payload), "the list never includes payloads");

  const byPhone = await api("/api/whatsapp/webhook-events?phone=919000000000");
  assert.ok(byPhone.json.items.length >= 1 && byPhone.json.items.every((r) => r.contactNumber === "919000000000"));
  const byMsg = await api(`/api/whatsapp/webhook-events?messageId=${encodeURIComponent(id)}`);
  assert.equal(byMsg.json.items.length, 1);

  const detail = await api(`/api/whatsapp/webhook-events/${row.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.items[0].status, "failed");
  assert.equal(detail.json.items[0].errorCode, "131026", "error details are shown");
  assert.ok(detail.json.payload, "the redacted payload is included");

  // A delivery whose processing failed is listed as retrying, and then as failed once it has given up.
  const bad = await beginDelivery({ eventType: "messages", eventKey: "ev-visible-1", payload: { x: 1 }, items: [{ kind: "status", messageId: "wamid.VISIBLE", status: "sent" }] });
  await finishDelivery(bad.event._id, { error: "Temporary database error" });
  const retrying = await api("/api/whatsapp/webhook-events?status=retrying");
  const r1 = retrying.json.items.find((r) => r.messageId === "wamid.VISIBLE");
  assert.equal(r1.processingStatus, "retrying");
  assert.equal(r1.processingError, "Temporary database error");
  assert.equal(r1.attempts, 1);

  assert.equal((await api("/api/whatsapp/webhook-events?status=exploded")).status, 400);
  assert.equal((await api("/api/whatsapp/webhook-events/not-an-id")).status, 400);
  assert.equal((await api("/api/whatsapp/webhook-events/507f1f77bcf86cd799439011")).status, 404);
});

test("inbox: lists incoming messages and says which ones can be answered, and why not", async () => {
  assert.equal((await req("/api/inbox")).status, 401);

  const open = await openWindow();
  await deliver(inboundEvent(open.phoneNumber, "wamid.INBOX1", { type: "text", text: { body: "Is the sale still on?" } }));
  await deliver(inboundEvent("919888800001", "wamid.INBOX2", { type: "text", text: { body: "Hello from a stranger" } }, "Stranger"));

  const inbox = await api("/api/inbox?limit=50");
  assert.equal(inbox.status, 200);
  const mine = inbox.json.items.find((i) => i.messageId === "wamid.INBOX1");
  assert.equal(mine.content, "Is the sale still on?");
  assert.equal(mine.canReply, true);
  assert.equal(mine.replyBlockedReason, null);
  assert.equal(mine.contactName, open.name);

  const stranger = inbox.json.items.find((i) => i.messageId === "wamid.INBOX2");
  assert.equal(stranger.canReply, false);
  assert.match(stranger.replyBlockedReason, /not a saved contact/);

  await Contact.updateOne({ _id: open._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } });
  const expired = (await api("/api/inbox?limit=50")).json.items.find((i) => i.messageId === "wamid.INBOX1");
  assert.equal(expired.canReply, false, "after 24 hours free-form replies are not allowed");
  assert.match(expired.replyBlockedReason, /24-hour/);
});

test("inbox reply: only to eligible contacts within 24 hours, and only through the official API path", async () => {
  const contact = await openWindow();
  const ok = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "Thanks for asking, yes it is." } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.accepted, true);
  assert.equal(ok.json.status, "queued", "accepted by WhatsApp, not yet delivered");
  const out = await MessageLog.findOne({ messageId: ok.json.messageId }).lean();
  assert.equal(out.direction, "outbound");
  assert.equal(String(out.contactId), String(contact._id));

  const window = await openWindow();
  await Contact.updateOne({ _id: window._id }, { $set: { lastInboundAt: new Date(Date.now() - 30 * 3_600_000) } });
  const closed = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(window._id), text: "Hi again" } });
  assert.equal(closed.status, 409);
  assert.equal(closed.json.code, "OUTSIDE_WINDOW");

  const opted = await openWindow();
  await deliver(inboundEvent(opted.phoneNumber, "wamid.STOP1", { type: "text", text: { body: "STOP" } }));
  const blocked = await api("/api/inbox/reply", { method: "POST", body: { contactId: String(opted._id), text: "Still there?" } });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.json.code, "NOT_ELIGIBLE", "people who replied STOP are never messaged");
  assert.ok(await Unsubscribe.exists({ phoneNumber: opted.phoneNumber }));

  assert.equal((await api("/api/inbox/reply", { method: "POST", body: { contactId: "507f1f77bcf86cd799439011", text: "x" } })).status, 404);
  assert.equal((await api("/api/inbox/reply", { method: "POST", body: { contactId: "bad-id", text: "x" } })).status, 400);
  assert.equal((await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "   " } })).status, 400, "empty replies are refused");
  assert.equal((await api("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "x".repeat(4097) } })).status, 400, "replies are capped at WhatsApp's limit");
  assert.equal((await req("/api/inbox/reply", { method: "POST", body: { contactId: String(contact._id), text: "x" } })).status, 401);
  const crossSite = await req("/api/inbox/reply", { method: "POST", cookie, headers: { Origin: "https://evil.example" }, body: { contactId: String(contact._id), text: "x" } });
  assert.equal(crossSite.status, 403, "cross-site requests are refused");
});
