/**
 * Phase 9: bulk campaign engine, tested end to end (real MongoDB, fake Meta Graph API on port 4020).
 * Audience rules, confirmation, queue, pacing, retries, ambiguous outcomes, crash recovery, pause/resume/cancel, daily limit, webhooks.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const uri = process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/aswm_test_campaigns";
if (!/test/i.test(uri)) throw new Error("The test database name must contain 'test' (it is dropped)");
const PORT = 4020;
Object.assign(process.env, {
  MONGODB_URI: uri, SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY || randomBytes(32).toString("base64"),
  WHATSAPP_GRAPH_BASE_URL: `http://127.0.0.1:${PORT}`, WHATSAPP_RETRY_BASE_MS: "5", WHATSAPP_REQUEST_TIMEOUT_MS: "700",
  CAMPAIGN_BACKOFF_BASE_MS: "30", CAMPAIGN_STATUS_CHECK_MS: "0", CAMPAIGN_DEFAULT_PACING_MS: "0", NODE_ENV: "test",
});

const { connectDB, disconnectDB } = await import("../../src/lib/db/connect.js");
const M = await import("../../src/models/index.js");
const { startGraphMock } = await import("./mocks/graph-mock.mjs");
const { saveSettings } = await import("../../src/services/whatsapp/credentials.js");
const { createCampaign, getCampaign } = await import("../../src/services/campaignService.js");
const C = await import("../../src/services/campaigns/campaignController.js");
const { buildPreview } = await import("../../src/services/campaigns/campaignPreview.js");
const { processCampaign } = await import("../../src/services/campaigns/campaignProcessor.js");
const { workerTick } = await import("../../src/services/campaigns/campaignWorker.js");
const { runSchedulerTick } = await import("../../src/services/scheduleService.js");
const Q = await import("../../src/services/campaigns/campaignQueue.js");
const { recoverStaleSending, backoffDelayMs, classifyFailure } = await import("../../src/services/campaigns/retryManager.js");
const { setManualDailyCap, dailyUsage, parseMessagingLimit } = await import("../../src/services/campaigns/campaignLimits.js");
const { processWebhookPayload } = await import("../../src/services/whatsapp/webhookProcessor.js");
const { applyPendingStatuses } = await import("../../src/services/recipientService.js");
const { WhatsAppApiError } = await import("../../src/services/whatsapp/errors.js");

const TOKEN = "EAAGcampaignTestToken1234567890abcdef", APP_SECRET = "abcdef0123456789abcdef0123456789", PHONE_ID = "109876543210", WABA_ID = "208765432109", APP_ID = "308765432198";
let mock, tpl, n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const phone = (tail) => `9198${String(++n).padStart(4, "0")}${tail ?? String(1000 + (n % 8000))}`;
const mk = (extra = {}, tail) => M.Contact.create({ name: `Person ${n + 1}`, countryCode: "91", phoneNumber: phone(tail), whatsappOptIn: true, optInSource: "manual", optInAt: new Date(), ...extra });
const mkGroup = async (contacts) => M.ContactGroup.create({ name: `G${Math.random().toString(36).slice(2, 8)}`, contactCount: contacts.length }).then(async (g) => { await M.Contact.updateMany({ _id: { $in: contacts.map((c) => c._id) } }, { $addToSet: { groups: g._id } }); return g; });
const state = () => fetch(`http://127.0.0.1:${PORT}/__state`).then((r) => r.json());
const hitsFor = async (to) => (await state()).requests.filter((r) => r.method === "POST" && r.path === `${PHONE_ID}/messages` && r.json?.to === to).length;
const messagePosts = async () => (await state()).requests.filter((r) => r.method === "POST" && r.path === `${PHONE_ID}/messages`);
const settings = { concurrency: 2, pacingMs: 0, maxAttempts: 3 };
async function campaignFor(contacts, extra = {}) {
  const g = await mkGroup(contacts);
  return createCampaign({ name: `Camp ${++n}`, messageType: "template", templateId: tpl._id, templateConfig: { mapping: { body: { 1: "name" } } }, targetGroups: [g._id], settings, ...extra });
}
const launch = async (c) => {
  const p = await buildPreview(c._id);
  return C.startCampaign(c._id, { confirm: true, expectedEligible: p.audience.eligible });
};
const quiesce = (id) => M.Campaign.updateMany({ _id: { $ne: id }, status: { $in: ["queued", "running", "scheduled"] } }, { $set: { status: "cancelled" } });
const rec = (campaignId, filter = {}) => M.CampaignRecipient.find({ campaignId, ...filter }).sort({ _id: 1 }).lean();
const wrap = (value) => ({ object: "whatsapp_business_account", entry: [{ id: WABA_ID, changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID }, ...value } }] }] });
const statusEvent = (id, status, extra = {}) => wrap({ statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: "919000000000", ...extra }] });

before(async () => {
  await connectDB();
  await Promise.all(Object.values(M.models).map((Model) => Model.deleteMany({})));
  mock = await startGraphMock({ port: PORT, token: TOKEN, appSecret: APP_SECRET, phoneId: PHONE_ID, wabaId: WABA_ID, appId: APP_ID });
  await saveSettings({ accessToken: TOKEN, appSecret: APP_SECRET, phoneNumberId: PHONE_ID, businessAccountId: WABA_ID, appId: APP_ID });
  tpl = await M.MessageTemplate.create({ name: "Welcome", metaTemplateName: "welcome_offer", language: "en", category: "MARKETING", status: "approved", components: [{ type: "BODY", text: "Hi {{1}}, welcome!" }] });
});
after(async () => {
  await mock.close();
  await M.AppSetting.deleteMany({}); // the credentials of this suite are encrypted with its own key: leave nothing behind for other suites
  await disconnectDB();
});

test("unit: backoff grows exponentially with jitter, honours Retry-After; failures are classified safely", () => {
  const o = { baseMs: 1000, maxMs: 60_000, random: () => 1 };
  assert.deepEqual([1, 2, 3, 4].map((a) => backoffDelayMs(a, o)), [1000, 2000, 4000, 8000]);
  assert.equal(backoffDelayMs(20, o), 60_000, "capped");
  assert.equal(backoffDelayMs(1, { ...o, retryAfterMs: 9000 }), 9000, "Retry-After wins");
  assert.ok(backoffDelayMs(3, { ...o, random: () => 0 }) >= 2000, "jitter never goes below 50%");
  const mkErr = (extra) => new WhatsAppApiError({ category: "unknown", message: "x", ...extra });
  assert.equal(classifyFailure(mkErr({ category: "network", ambiguous: true })).action, "ambiguous");
  assert.equal(classifyFailure(mkErr({ category: "rate_limit", code: 130429, retryable: true })).action, "retry");
  assert.equal(classifyFailure(mkErr({ category: "rate_limit", code: 131048, retryable: true })).action, "pause", "spam rate limit is account-level");
  assert.equal(classifyFailure(mkErr({ category: "auth", code: 190 })).action, "pause");
  assert.equal(classifyFailure(mkErr({ category: "recipient", code: 131026 })).action, "fail");
  assert.equal(classifyFailure(new TypeError("boom")).action, "ambiguous", "unknown errors after the point of no return are never 'safe to retry'");
  assert.deepEqual([parseMessagingLimit("TIER_250").max, parseMessagingLimit("TIER_1K").max, parseMessagingLimit("TIER_UNLIMITED").unlimited, parseMessagingLimit("weird").known], [250, 1000, true, false]);
});

test("audience: groups + individuals, removals, duplicates, opt-out, suppression, blocked, invalid, outside window", async () => {
  const good = [await mk(), await mk(), await mk()];
  const notIn = await mk({ whatsappOptIn: false, optInSource: undefined, optInAt: null }); // never opted in (no opt-out either)
  const out = await mk({ optOutAt: new Date(), whatsappOptIn: false });
  const supp = await mk();
  await M.Unsubscribe.create({ phoneNumber: supp.phoneNumber, source: "manual" });
  const blocked = await mk({ status: "blocked" });
  const inactive = await mk({ status: "inactive" });
  const bad = await M.Contact.collection.insertOne({ name: "Bad number", countryCode: "91", phoneNumber: "12345", whatsappOptIn: true, optInSource: "manual", optInAt: new Date(), status: "active", groups: [], tags: [], createdAt: new Date(), updatedAt: new Date() });
  const removed = await mk();
  const individual = await mk();
  const g1 = await mkGroup([...good, notIn, out, supp, blocked, inactive, removed]);
  await M.Contact.updateOne({ _id: bad.insertedId }, { $set: { groups: [g1._id] } });
  const g2 = await mkGroup([good[0]]); // good[0] is in two selected groups
  const c = await createCampaign({ name: "Audience", messageType: "template", templateId: tpl._id, templateConfig: { mapping: { body: { 1: "name" } } }, targetGroups: [g1._id, g2._id], individualContacts: [individual._id, good[1]._id], excludedContacts: [removed._id], settings });
  const p = await buildPreview(c._id);
  assert.equal(p.audience.eligible, 4, "3 good + 1 individual");
  assert.equal(p.audience.invalid, 1);
  assert.equal(p.audience.excluded, 5);
  assert.equal(p.audience.removed, 1);
  assert.ok(p.audience.duplicates >= 2, "good[0] in two groups, good[1] also individual");
  for (const r of ["not_opted_in", "opted_out", "suppressed", "blocked", "inactive", "invalid_phone"]) assert.equal(p.audience.byReason[r], 1, r);
  assert.equal(p.message.kind, "template");
  assert.match(JSON.stringify(p.message.samples), /Person/, "personalised sample");
  assert.equal(p.canStart, true);
  // text campaign: only people inside the 24-hour window
  const win = await mk({ lastInboundAt: new Date() }), old = await mk({ lastInboundAt: new Date(Date.now() - 3 * 86_400_000) });
  const tg = await mkGroup([win, old]);
  const t = await createCampaign({ name: "Text window", messageType: "text", messageContent: "Hello {{name}}", targetGroups: [tg._id] });
  const tp = await buildPreview(t._id);
  assert.deepEqual([tp.audience.eligible, tp.audience.byReason.outside_window], [1, 1]);
  assert.ok(tp.warnings.some((w) => /24 hours/.test(w)));
});

test("confirmation: refused without confirm or with a stale count; accepted once; double start blocked; rows frozen", async () => {
  const people = [await mk(), await mk(), await mk(), await mk({ whatsappOptIn: false, optInSource: undefined })];
  const c = await campaignFor(people);
  await assert.rejects(C.startCampaign(c._id, { expectedEligible: 3 }), (e) => e.status === 400 && /confirmation/i.test(e.message));
  await assert.rejects(C.startCampaign(c._id, { confirm: true }), (e) => e.status === 400);
  await assert.rejects(C.startCampaign(c._id, { confirm: true, expectedEligible: 99 }), (e) => e.status === 409 && /changed/.test(e.message));
  assert.equal((await rec(c._id)).length, 0, "a refused start leaves no rows behind");
  assert.equal((await getCampaign(c._id)).status, "draft");
  const r = await C.startCampaign(c._id, { confirm: true, expectedEligible: 3 });
  assert.equal(r.campaign.status, "queued");
  assert.deepEqual([r.campaign.eligibleCount, r.campaign.excludedCount, r.campaign.totalRecipients, r.campaign.queuedCount], [3, 1, 4, 3]);
  await assert.rejects(C.startCampaign(c._id, { confirm: true, expectedEligible: 3 }), (e) => e.status === 409);
  await assert.rejects(M.CampaignRecipient.create({ campaignId: c._id, contactId: people[0]._id, phoneNumber: people[0].phoneNumber }), /duplicate key/);
  assert.equal(await M.Campaign.countDocuments({ _id: c._id, status: "queued" }), 1);
});

test("happy path: each recipient gets exactly ONE request; API success is 'submitted', never 'delivered'; webhooks advance it", async () => {
  const people = [await mk(), await mk(), await mk(), await mk(), await mk()];
  const c = await campaignFor(people);
  await launch(c);
  await quiesce(c._id);
  const before = (await messagePosts()).length;
  const tick = await workerTick({ workerId: "t1", ignoreThrottle: true });
  assert.equal(tick.results[0].outcome, "completed");
  const posts = (await messagePosts()).slice(before);
  assert.equal(posts.length, 5);
  assert.equal(new Set(posts.map((p) => p.json.to)).size, 5, "no number was messaged twice");
  const rows = await rec(c._id);
  for (const r of rows) {
    assert.equal(r.status, "submitted");
    assert.match(r.messageId, /^wamid\.MOCK/);
    assert.equal(r.attempts, 1);
    assert.ok(r.submittedAt && !r.sentAt && !r.deliveredAt, "HTTP success is not proof of delivery");
    assert.equal(posts.find((p) => p.json.to === r.phoneNumber).json.biz_opaque_callback_data, `cr:${r._id}`);
  }
  assert.equal(await M.MessageLog.countDocuments({ campaignId: c._id, status: "submitted", direction: "outbound" }), 5);
  let camp = await getCampaign(c._id);
  assert.deepEqual([camp.status, camp.submittedCount, camp.sentCount, camp.deliveredCount, camp.readCount, camp.failedCount], ["completed", 5, 0, 0, 0, 0]);
  await processWebhookPayload(statusEvent(rows[0].messageId, "sent"));
  await processWebhookPayload(statusEvent(rows[0].messageId, "delivered"));
  await processWebhookPayload(statusEvent(rows[0].messageId, "read"));
  await processWebhookPayload(statusEvent(rows[1].messageId, "delivered")); // 'sent' skipped: still moves forward
  await processWebhookPayload(statusEvent(rows[0].messageId, "sent"));     // late duplicate must not move it back
  await processWebhookPayload(statusEvent(rows[2].messageId, "failed", { errors: [{ code: 131026, title: "undeliverable" }] }));
  camp = await getCampaign(c._id);
  assert.deepEqual([camp.submittedCount, camp.sentCount, camp.deliveredCount, camp.readCount, camp.failedCount], [5, 2, 2, 1, 1]);
  assert.equal((await M.CampaignRecipient.findById(rows[0]._id)).status, "read");
  const progress = await C.getProgress(c._id);
  assert.deepEqual([progress.stats.submitted, progress.stats.read, progress.stats.failed, progress.stats.eligible], [5, 1, 1, 5]);
});

test("duplicate prevention: concurrent claims and two workers never double-send", async () => {
  const people = await Promise.all(Array.from({ length: 8 }, () => mk()));
  const c = await campaignFor(people, { settings: { concurrency: 4, pacingMs: 0, maxAttempts: 3 } });
  await launch(c);
  const claims = await Promise.all(Array.from({ length: 20 }, () => Q.claimNextRecipient(c._id, { workerId: "x", leaseMs: 60_000 })));
  const got = claims.filter(Boolean);
  assert.equal(got.length, 8);
  assert.equal(new Set(got.map((r) => String(r._id))).size, 8, "every recipient claimed by exactly one caller");
  assert.equal(new Set(got.map((r) => r.sendToken)).size, 8);
  // a stale holder cannot overwrite the current owner
  assert.equal(await Q.markSubmitStarted({ ...got[0], sendToken: "stale-token" }), null);
  await M.CampaignRecipient.updateMany({ campaignId: c._id }, { $set: { status: "queued" }, $unset: { leaseUntil: 1, lockedBy: 1, sendToken: 1 } });
  const before = (await messagePosts()).length;
  const [a, b] = await Promise.all([processCampaign(c._id, { workerId: "A", ignoreThrottle: true }), processCampaign(c._id, { workerId: "B", ignoreThrottle: true })]);
  assert.deepEqual([a.outcome, b.outcome].sort(), ["completed", "skipped"], "the campaign lease allows one runner");
  const posts = (await messagePosts()).slice(before);
  assert.equal(posts.length, 8);
  assert.equal(new Set(posts.map((p) => p.json.to)).size, 8);
});

test("rate limit: backoff retry succeeds, the campaign slows down; retries are capped", async () => {
  const slowPerson = await mk({}, "9012");
  const other = await mk();
  const c = await campaignFor([slowPerson, other], { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 4 } });
  await launch(c);
  const started = Date.now();
  for (let i = 0; i < 25; i++) {
    await processCampaign(c._id, { workerId: "r", ignoreThrottle: true });
    if ((await getCampaign(c._id)).status === "completed") break;
    await sleep(120);
  }
  assert.ok(Date.now() - started >= 250, "the engine cooled down after the rate limit instead of hammering");
  const row = (await rec(c._id, { phoneNumber: slowPerson.phoneNumber }))[0];
  assert.equal(row.status, "submitted");
  assert.equal(row.attempts, 3, "two rate-limited tries, then accepted");
  assert.equal(await hitsFor(slowPerson.phoneNumber), 3);
  assert.ok((await getCampaign(c._id)).throttle.currentPacingMs >= 250, "pacing was raised after the rate limit");
  // retries are capped
  const stubborn = await mk({}, "9012");
  mock.state.hits[stubborn.phoneNumber] = -100; // keeps failing
  const c2 = await campaignFor([stubborn], { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 2 } });
  await launch(c2);
  for (let i = 0; i < 15 && (await getCampaign(c2._id)).status !== "completed"; i++) { await processCampaign(c2._id, { workerId: "r", ignoreThrottle: true }); await sleep(120); }
  const failed = (await rec(c2._id))[0];
  assert.equal(failed.status, "failed");
  assert.match(failed.errorMessage, /gave up after 2 attempts/);
  assert.equal(failed.attempts, 2);
});

test("ambiguous outcomes are NEVER retried: timeout, gateway error with no body, accepted-then-dropped connection", async () => {
  const slow = await mk({}, "9006"), fine = await mk(), gateway = await mk({}, "9009"), fine2 = await mk(), dropped = await mk({}, "9011");
  const c = await campaignFor([slow, fine, gateway, fine2, dropped], { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 5 } });
  await launch(c);
  await processCampaign(c._id, { workerId: "amb", ignoreThrottle: true });
  await processCampaign(c._id, { workerId: "amb", ignoreThrottle: true });
  await sleep(300);
  const rows = Object.fromEntries((await rec(c._id)).map((r) => [r.phoneNumber, r]));
  for (const person of [slow, gateway, dropped]) {
    assert.equal(rows[person.phoneNumber].status, "unconfirmed", person.phoneNumber);
    assert.equal(await hitsFor(person.phoneNumber), 1, "one request only, no automatic retry");
  }
  assert.equal(rows[fine.phoneNumber].status, "submitted");
  assert.equal(rows[fine2.phoneNumber].status, "submitted");
  // the dropped one WAS accepted by Meta. Its status webhook carries our callback data and repairs the row.
  const accepted = (await state()).accepted.find((a) => a.to === dropped.phoneNumber);
  assert.equal(accepted.callback, `cr:${rows[dropped.phoneNumber]._id}`);
  await processWebhookPayload(statusEvent(accepted.id, "delivered", { biz_opaque_callback_data: accepted.callback }));
  const repaired = await M.CampaignRecipient.findById(rows[dropped.phoneNumber]._id).lean();
  assert.equal(repaired.status, "delivered");
  assert.equal(repaired.messageId, accepted.id);
  assert.equal(await M.MessageLog.countDocuments({ messageId: accepted.id }), 1);
  // humans resolve the rest
  await assert.rejects(C.resolveUnconfirmed(c._id, rows[slow.phoneNumber]._id, { action: "resend" }), (e) => e.status === 400 && /second copy/.test(e.message));
  assert.equal((await C.resolveUnconfirmed(c._id, rows[slow.phoneNumber]._id, { action: "mark_failed" })).status, "failed");
  assert.equal((await C.resolveUnconfirmed(c._id, rows[gateway.phoneNumber]._id, { action: "resend", confirmDuplicateRisk: true })).status, "queued");
  const camp = await getCampaign(c._id);
  assert.equal(camp.status, "queued", "a resend reopens a finished campaign");
});

test("circuit breaker: several unclear answers in a row pause the campaign instead of piling up unconfirmed messages", async () => {
  const people = [await mk({}, "9009"), await mk({}, "9009"), await mk({}, "9009"), await mk(), await mk()];
  const c = await campaignFor(people, { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 3 } });
  await launch(c);
  const r = await processCampaign(c._id, { workerId: "cb", ignoreThrottle: true });
  assert.equal(r.outcome, "paused");
  const camp = await getCampaign(c._id);
  assert.match(camp.pauseReason, /without a clear answer/);
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "unconfirmed" }), 3);
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "queued" }), 2, "the rest was never touched");
});

test("systemic error (billing) pauses the campaign; nothing is lost; recipient is queued again without losing an attempt", async () => {
  const bad = await mk({}, "9013");
  const others = [await mk(), await mk()];
  const c = await campaignFor([bad, ...others], { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 3 } });
  await M.Contact.updateOne({ _id: bad._id }, { $set: { createdAt: new Date(0) } });
  await launch(c);
  const first = (await rec(c._id, { status: "queued" }))[0];
  const r = await processCampaign(c._id, { workerId: "sys", ignoreThrottle: true });
  const camp = await getCampaign(c._id);
  if (String(first.contactId) === String(bad._id)) {
    assert.equal(r.outcome, "paused");
    assert.equal(camp.status, "paused");
    assert.match(camp.pauseReason, /payment/i);
    assert.equal((await rec(c._id, { contactId: bad._id }))[0].status, "queued");
    assert.equal((await rec(c._id, { contactId: bad._id }))[0].attempts, 0);
    assert.equal((await C.resumeCampaign(c._id)).status, "queued");
  } else {
    assert.ok(["paused", "completed"].includes(camp.status));
  }
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: { $in: ["submitted", "queued"] } }), 3, "every recipient is either submitted or still waiting");
});

test("pause, resume and cancel are honoured between messages", async () => {
  const people = await Promise.all(Array.from({ length: 6 }, () => mk()));
  const c = await campaignFor(people, { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 3 } });
  await launch(c);
  await quiesce(c._id);
  let sent = 0;
  const r = await processCampaign(c._id, { workerId: "p", ignoreThrottle: true, hooks: { afterSubmit: async () => { if (++sent === 2) await C.pauseCampaign(c._id); } } });
  assert.equal(r.outcome, "paused");
  assert.equal((await getCampaign(c._id)).status, "paused");
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "submitted" }), 2);
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "queued" }), 4, "the rest waits, untouched");
  assert.equal((await workerTick({ workerId: "p", ignoreThrottle: true })).results.length, 0, "a paused campaign is not processed");
  await C.resumeCampaign(c._id);
  assert.equal((await processCampaign(c._id, { workerId: "p", ignoreThrottle: true })).outcome, "completed");
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "submitted" }), 6);
  // cancel
  const people2 = await Promise.all(Array.from({ length: 5 }, () => mk()));
  const c2 = await campaignFor(people2, { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 3 } });
  await launch(c2);
  let k = 0;
  const r2 = await processCampaign(c2._id, { workerId: "p", ignoreThrottle: true, hooks: { afterSubmit: async () => { if (++k === 1) await C.cancelCampaign(c2._id); } } });
  assert.equal(r2.outcome, "cancelled");
  const camp2 = await getCampaign(c2._id);
  assert.deepEqual([camp2.status, camp2.submittedCount, camp2.cancelledCount], ["cancelled", 1, 4]);
  await assert.rejects(C.resumeCampaign(c2._id), (e) => e.status === 409);
});

test("crash recovery: unsent claims go back to the queue; claims that reached Meta become 'unconfirmed', never re-sent", async () => {
  const people = [await mk(), await mk(), await mk()];
  const c = await campaignFor(people);
  await launch(c);
  const rows = await rec(c._id);
  const past = new Date(Date.now() - 60_000);
  await M.CampaignRecipient.updateOne({ _id: rows[0]._id }, { $set: { status: "sending", sendToken: "a", leaseUntil: past, lockedBy: "dead", submitStartedAt: null } });
  await M.CampaignRecipient.updateOne({ _id: rows[1]._id }, { $set: { status: "sending", sendToken: "b", leaseUntil: past, lockedBy: "dead", submitStartedAt: past, attempts: 1 } });
  await M.CampaignRecipient.updateOne({ _id: rows[2]._id }, { $set: { status: "sending", sendToken: "c", leaseUntil: new Date(Date.now() + 60_000), lockedBy: "alive" } });
  assert.deepEqual(await recoverStaleSending(), { requeued: 1, unconfirmed: 1 });
  const after = await rec(c._id);
  assert.deepEqual(after.map((r) => r.status), ["queued", "unconfirmed", "sending"], "a live lease is left alone");
  assert.equal(after[1].errorCode, "WORKER_STOPPED");
});

test("daily messaging limit: sending waits instead of going past it", async () => {
  const people = await Promise.all(Array.from({ length: 6 }, () => mk()));
  const c = await campaignFor(people, { settings: { concurrency: 1, pacingMs: 0, maxAttempts: 3 } });
  await launch(c);
  await quiesce(c._id);
  const { used } = await dailyUsage();
  await setManualDailyCap(used + 3);
  try {
    const p = await buildPreview(c._id);
    assert.equal(p.limits.daily.headroom, 3);
    const r = await processCampaign(c._id, { workerId: "cap", ignoreThrottle: true });
    assert.equal(r.outcome, "waiting");
    assert.match(r.reason, /Daily messaging limit/);
    assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "submitted" }), 3);
    const camp = await getCampaign(c._id);
    assert.ok(camp.throttle.until > new Date(), "it will wake up when the limit frees");
    assert.equal((await workerTick({ workerId: "cap" })).results.length, 0, "not processed again before then");
  await M.Campaign.updateOne({ _id: c._id }, { $set: { status: "cancelled" } });
  } finally {
    await setManualDailyCap(null);
  }
});

test("webhook faster than our own database write is not lost", async () => {
  const person = await mk();
  const c = await campaignFor([person]);
  await launch(c);
  const row = await Q.claimNextRecipient(c._id, { workerId: "w", leaseMs: 60_000 });
  await Q.markSubmitStarted(row);
  await processWebhookPayload(statusEvent("wamid.EARLYBIRD", "sent")); // arrives before the API response was stored
  await processWebhookPayload(statusEvent("wamid.EARLYBIRD", "delivered"));
  assert.equal(await M.PendingStatus.countDocuments({ messageId: "wamid.EARLYBIRD" }), 2);
  await Q.markSubmitted(row, { messageId: "wamid.EARLYBIRD" });
  assert.equal(await applyPendingStatuses("wamid.EARLYBIRD"), 2);
  assert.equal((await M.CampaignRecipient.findById(row._id)).status, "delivered");
  assert.equal(await M.PendingStatus.countDocuments({ messageId: "wamid.EARLYBIRD" }), 0);
});

test("scheduled campaigns start when due; unconfirmed schedules never send; retry-failed only touches never-accepted messages", async () => {
  const people = [await mk(), await mk()];
  const c = await campaignFor(people);
  const r = await C.startCampaign(c._id, { confirm: true, expectedEligible: 2, scheduleAt: new Date(Date.now() + 3_600_000).toISOString() });
  assert.equal(r.campaign.status, "scheduled");
  await quiesce(c._id);
  assert.equal((await workerTick({ workerId: "s" })).results.length, 0, "not due yet");
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: new Date(Date.now() - 1000) } });
  await M.Campaign.updateOne({ _id: c._id }, { $set: { scheduledAt: new Date(Date.now() - 1000) } }); // the time has come (the worker also checks the campaign's own time)
  assert.equal((await runSchedulerTick({ workerId: "s" })).started, 1, "the scheduler (not the campaign worker) starts it");
  const t = await workerTick({ workerId: "s", ignoreThrottle: true });
  assert.equal(t.results[0].outcome, "completed");
  assert.equal(await M.CampaignRecipient.countDocuments({ campaignId: c._id, status: "submitted" }), 2);
  // legacy schedule that was never confirmed is refused
  const legacy = await campaignFor([await mk()]);
  const { scheduleCampaign } = await import("../../src/services/campaignService.js");
  await scheduleCampaign(legacy._id, new Date(Date.now() + 5000));
  await M.ScheduledCampaign.updateOne({ campaignId: legacy._id }, { $set: { scheduledFor: new Date(Date.now() - 1000) } });
  const before = (await messagePosts()).length;
  await runSchedulerTick({ workerId: "s" });
  await workerTick({ workerId: "s", ignoreThrottle: true });
  assert.equal((await messagePosts()).length, before);
  assert.equal((await M.ScheduledCampaign.findOne({ campaignId: legacy._id })).status, "failed");
  // retry failed
  const rows = await rec(c._id);
  await M.CampaignRecipient.updateOne({ _id: rows[0]._id }, { $set: { status: "failed", errorCode: "x" } }); // accepted earlier (has messageId)
  await M.CampaignRecipient.updateOne({ _id: rows[1]._id }, { $set: { status: "failed", errorCode: "y" }, $unset: { messageId: 1 } });
  assert.equal((await C.retryFailed(c._id)).requeued, 1);
});
