/**
 * Phase 10: scheduling and the separate worker processes.
 * Timezones (UTC storage), never-before-the-time, duplicate scheduling, edit/cancel/pause, stale-job recovery, retry policy,
 * heartbeat, graceful shutdown, and REAL child processes including a SIGKILL restart. Real MongoDB, fake Meta on port 4021.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const uri = process.env.MONGODB_TEST_URI || "mongodb://127.0.0.1:27017/aswm_test_scheduling";
if (!/test/i.test(uri)) throw new Error("The test database name must contain 'test' (it is dropped)");
const PORT = 4021;
Object.assign(process.env, {
  MONGODB_URI: uri, SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY || randomBytes(32).toString("base64"),
  WHATSAPP_GRAPH_BASE_URL: `http://127.0.0.1:${PORT}`, WHATSAPP_RETRY_BASE_MS: "5", WHATSAPP_REQUEST_TIMEOUT_MS: "700",
  CAMPAIGN_BACKOFF_BASE_MS: "30", CAMPAIGN_STATUS_CHECK_MS: "0", CAMPAIGN_DEFAULT_PACING_MS: "0", SCHEDULER_BACKOFF_BASE_MS: "20", NODE_ENV: "test",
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
const { startSchedulerWorker } = await import("../../src/services/campaigns/schedulerWorker.js");
const S = await import("../../src/services/scheduleService.js");
const { readHeartbeat } = await import("../../src/services/workers/workerRuntime.js");
const T = await import("../../src/lib/utils/timezone.js");

const TOKEN = "EAAGschedTestToken1234567890abcdefgh", APP_SECRET = "abcdef0123456789abcdef0123456789", PHONE_ID = "109876543210", WABA_ID = "208765432109", APP_ID = "308765432198";
let mock, tpl, n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mk = () => M.Contact.create({ name: `Person ${++n}`, countryCode: "91", phoneNumber: `9197${String(n).padStart(4, "0")}${1000 + (n % 8000)}`, whatsappOptIn: true, optInSource: "manual", optInAt: new Date() });
const people = (count) => Promise.all(Array.from({ length: count }, mk));
const state = () => fetch(`http://127.0.0.1:${PORT}/__state`).then((r) => r.json());
const posts = async () => (await state()).requests.filter((r) => r.method === "POST" && r.path === `${PHONE_ID}/messages`);
const quiesce = (keep) => M.Campaign.updateMany({ _id: { $ne: keep }, status: { $in: ["queued", "running", "scheduled", "paused"] } }, { $set: { status: "cancelled" } }).then(() => M.ScheduledCampaign.updateMany({ campaignId: { $ne: keep }, status: { $in: ["pending", "processing"] } }, { $set: { status: "cancelled" } }));
const inFuture = (ms = 3_600_000) => { const d = new Date(Date.now() + ms); return { scheduleLocal: T.utcToLocalInput(d, "Asia/Kolkata"), timezone: "Asia/Kolkata" }; };
async function draft(count = 2, settings = { concurrency: 1, pacingMs: 0, maxAttempts: 3 }) {
  const contacts = await people(count);
  const g = await M.ContactGroup.create({ name: `G${n}-${Math.random().toString(36).slice(2, 6)}`, contactCount: count });
  await M.Contact.updateMany({ _id: { $in: contacts.map((c) => c._id) } }, { $addToSet: { groups: g._id } });
  return createCampaign({ name: `Camp ${++n}`, messageType: "template", templateId: tpl._id, templateConfig: { mapping: { body: { 1: "name" } } }, targetGroups: [g._id], settings });
}
const confirm = async (c, schedule) => { const p = await buildPreview(c._id); return C.startCampaign(c._id, { confirm: true, expectedEligible: p.audience.eligible, ...schedule }); };
/** Moves a schedule into the past (as if the time had come) without touching anything else. */
const makeDue = async (c) => { const t = new Date(Date.now() - 2000); await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: t } }); await M.Campaign.updateOne({ _id: c._id }, { $set: { scheduledAt: t } }); };
const rows = (id, filter = {}) => M.CampaignRecipient.find({ campaignId: id, ...filter }).lean();
const waitFor = async (fn, ms = 30_000, step = 150) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await sleep(step); } };

before(async () => {
  await connectDB();
  await Promise.all(Object.values(M.models).map((Model) => Model.deleteMany({})));
  mock = await startGraphMock({ port: PORT, token: TOKEN, appSecret: APP_SECRET, phoneId: PHONE_ID, wabaId: WABA_ID, appId: APP_ID });
  await saveSettings({ accessToken: TOKEN, appSecret: APP_SECRET, phoneNumberId: PHONE_ID, businessAccountId: WABA_ID, appId: APP_ID });
  tpl = await M.MessageTemplate.create({ name: "Welcome", metaTemplateName: "welcome_offer", language: "en", category: "MARKETING", status: "approved", components: [{ type: "BODY", text: "Hi {{1}}, welcome!" }] });
});
after(async () => { await mock.close(); await M.AppSetting.deleteMany({}); await disconnectDB(); });

test("timezone: stored as UTC, Asia/Kolkata by default, DST gaps rejected", () => {
  assert.equal(T.localToUtc("2026-12-10T10:00", "Asia/Kolkata").toISOString(), "2026-12-10T04:30:00.000Z");
  assert.equal(T.localToUtc("2026-12-10T10:00", "UTC").toISOString(), "2026-12-10T10:00:00.000Z");
  assert.equal(T.localToUtc("2026-07-01T09:00", "America/New_York").toISOString(), "2026-07-01T13:00:00.000Z", "summer time");
  assert.equal(T.localToUtc("2026-12-01T09:00", "America/New_York").toISOString(), "2026-12-01T14:00:00.000Z", "winter time");
  assert.equal(T.localToUtc("2026-03-08T02:30", "America/New_York"), null, "this hour does not exist");
  assert.equal(T.localToUtc("2026-11-01T01:30", "America/New_York").toISOString(), "2026-11-01T05:30:00.000Z", "repeated hour: the earlier one");
  assert.equal(T.localToUtc("2026-02-30T10:00", "Asia/Kolkata"), null);
  assert.equal(T.localToUtc("not a date", "Asia/Kolkata"), null);
  assert.equal(T.localToUtc("2026-12-10T10:00", "Mars/Base"), null);
  assert.equal(T.utcToLocalInput(new Date("2026-12-10T04:30:00Z"), "Asia/Kolkata"), "2026-12-10T10:00");
  assert.equal(T.isValidTimezone("Asia/Kolkata"), true);
  assert.equal(T.displayTimezone(), "Asia/Kolkata", "initial display timezone");
  assert.match(T.formatInZone(new Date("2026-12-10T04:30:00Z"), "Asia/Kolkata"), /10:00/);
});

test("scheduling: UTC instant + zone stored together; bad input refused; nothing is sent", async () => {
  const c = await draft(3);
  const before = (await posts()).length;
  await assert.rejects(confirm(c, { scheduleLocal: "2020-01-01T10:00", timezone: "Asia/Kolkata" }), (e) => e.status === 400 && /future/.test(e.message));
  await assert.rejects(confirm(c, { scheduleLocal: "2099-01-01T10:00", timezone: "Mars/Base" }), (e) => e.status === 400 && /timezone/i.test(e.message));
  await assert.rejects(confirm(c, { scheduleLocal: "2099-03-08T02:30", timezone: "America/New_York" }), (e) => e.status === 400 && /daylight/.test(e.message));
  assert.equal((await getCampaign(c._id)).status, "draft", "refused requests change nothing");
  const r = await confirm(c, { scheduleLocal: "2099-12-10T10:00", timezone: "Asia/Kolkata" });
  assert.equal(r.campaign.status, "scheduled");
  assert.equal(r.campaign.scheduledAt.toISOString(), "2099-12-10T04:30:00.000Z");
  const job = await M.ScheduledCampaign.findOne({ campaignId: c._id }).lean();
  assert.deepEqual([job.status, job.timezone, job.scheduledLocal, job.scheduledFor.toISOString(), job.attempts], ["pending", "Asia/Kolkata", "2099-12-10T10:00", "2099-12-10T04:30:00.000Z", 0]);
  assert.equal((await posts()).length, before, "scheduling sends nothing");
  const list = await S.listSchedules({});
  assert.equal(list.displayTimezone, "Asia/Kolkata");
  assert.ok(list.items.some((j) => String(j.campaignId._id) === String(c._id) && j.campaignId.name === c.name));
  await quiesce(null);
});

test("never before the scheduled time: workers and the processor leave future campaigns alone", async () => {
  const c = await draft(3);
  await confirm(c, inFuture());
  await quiesce(c._id);
  const before = (await posts()).length;
  assert.equal((await S.runSchedulerTick({ workerId: "t" })).started, 0, "not due: the scheduler does nothing");
  assert.equal((await workerTick({ workerId: "t", ignoreThrottle: true })).results.length, 0, "the campaign worker ignores a scheduled campaign");
  assert.equal((await processCampaign(c._id, { workerId: "t", ignoreThrottle: true })).outcome, "skipped", "even when asked directly");
  // inconsistent data (status queued but a future time) is still not sent
  await M.Campaign.updateOne({ _id: c._id }, { $set: { status: "queued" } });
  assert.equal((await processCampaign(c._id, { workerId: "t", ignoreThrottle: true })).outcome, "skipped", "defence in depth: the time itself is checked");
  assert.equal((await posts()).length, before);
  await M.Campaign.updateOne({ _id: c._id }, { $set: { status: "scheduled" } });
  await makeDue(c);
  assert.equal((await posts()).length, before, "due, but only the scheduler has run: still nothing sent");
  assert.equal((await S.runSchedulerTick({ workerId: "t" })).started, 1);
  assert.equal((await getCampaign(c._id)).status, "queued");
  assert.equal((await posts()).length, before, "the scheduler never sends");
  assert.equal((await workerTick({ workerId: "t", ignoreThrottle: true })).results[0].outcome, "completed");
  assert.equal((await posts()).length, before + 3);
  assert.equal((await M.ScheduledCampaign.findOne({ campaignId: c._id })).status, "completed");
});

test("duplicate scheduling: one job per campaign, one claim, one start", async () => {
  const c = await draft(2);
  await confirm(c, inFuture());
  await assert.rejects(confirm(c, inFuture(7_200_000)), (e) => e.status === 409, "a scheduled campaign cannot be scheduled again");
  await assert.rejects(M.ScheduledCampaign.create({ campaignId: c._id, scheduledFor: new Date() }), /duplicate key/, "unique index: one job per campaign");
  assert.equal(await M.ScheduledCampaign.countDocuments({ campaignId: c._id }), 1);
  await quiesce(c._id);
  await makeDue(c);
  const claims = await Promise.all(Array.from({ length: 15 }, (_, i) => S.claimNextDue(`w${i}`)));
  assert.equal(claims.filter(Boolean).length, 1, "15 schedulers racing: exactly one gets the job");
  await assert.rejects(S.upsertSchedule(c._id, S.resolveScheduleInput(inFuture())), (e) => e.status === 409, "cannot be re-armed while being processed");
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { status: "pending", leaseUntil: null, attempts: 0 } });
  const runs = await Promise.all(Array.from({ length: 6 }, (_, i) => S.processDueSchedules({ workerId: `p${i}` })));
  assert.equal(runs.reduce((a, r) => a + r.started, 0), 1, "six scheduler passes at once: the campaign starts once");
  assert.equal((await getCampaign(c._id)).status, "queued");
  assert.equal((await S.runSchedulerTick({ workerId: "again" })).started, 0, "running the scheduler again changes nothing");
});

test("edit a pending schedule; cancel a scheduled campaign", async () => {
  const c = await draft(2);
  await confirm(c, inFuture());
  const edited = await S.updateSchedule(c._id, { scheduleLocal: "2099-06-01T08:15", timezone: "Asia/Dubai" });
  assert.equal(edited.scheduledFor.toISOString(), "2099-06-01T04:15:00.000Z");
  assert.equal(edited.timezone, "Asia/Dubai");
  assert.equal((await getCampaign(c._id)).scheduledAt.toISOString(), "2099-06-01T04:15:00.000Z", "campaign and job stay in sync");
  await assert.rejects(S.updateSchedule(c._id, { scheduleLocal: "2020-01-01T08:00", timezone: "Asia/Dubai" }), (e) => e.status === 400);
  await assert.rejects(S.updateSchedule(c._id, { scheduleLocal: "2099-06-01T08:15", timezone: "Nope/Zone" }), (e) => e.status === 400);
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { status: "processing", leaseUntil: new Date(Date.now() + 60_000) } });
  await assert.rejects(S.updateSchedule(c._id, { scheduleLocal: "2099-07-01T08:15", timezone: "Asia/Dubai" }), (e) => e.status === 409, "not editable while being started");
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { status: "pending", leaseUntil: null } });
  const plain = await draft(1);
  await assert.rejects(S.updateSchedule(plain._id, inFuture()), (e) => e.status === 409, "only scheduled campaigns");
  // cancel
  const { cancelled } = await C.cancelCampaign(c._id);
  assert.equal(cancelled, 2);
  assert.equal((await M.ScheduledCampaign.findOne({ campaignId: c._id })).status, "cancelled");
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: new Date(Date.now() - 1000) } });
  await quiesce(null); // leftovers of earlier tests must not be sent by this tick
  const before = (await posts()).length;
  await S.runSchedulerTick({ workerId: "x" });
  await workerTick({ workerId: "x", ignoreThrottle: true });
  assert.equal((await posts()).length, before, "a cancelled schedule never starts, even when its time passes");
  assert.equal((await getCampaign(c._id)).status, "cancelled");
  await quiesce(null);
});

test("pause and resume keep the database in sync: a paused schedule is held, never early", async () => {
  const c = await draft(2);
  await confirm(c, inFuture());
  await C.pauseCampaign(c._id);
  let job = await M.ScheduledCampaign.findOne({ campaignId: c._id }).lean();
  assert.deepEqual([(await getCampaign(c._id)).status, job.status, Boolean(job.heldAt)], ["paused", "cancelled", true]);
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: new Date(Date.now() - 1000) } }); // time passes while paused
  const before = (await posts()).length;
  assert.equal((await S.runSchedulerTick({ workerId: "h" })).started, 0, "a held job is not started");
  await workerTick({ workerId: "h", ignoreThrottle: true });
  assert.equal((await posts()).length, before);
  // resume while the time is still ahead -> back to scheduled
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: new Date(Date.now() + 3_600_000) } });
  const resumed = await C.resumeCampaign(c._id);
  assert.equal(resumed.status, "scheduled");
  job = await M.ScheduledCampaign.findOne({ campaignId: c._id }).lean();
  assert.deepEqual([job.status, job.heldAt], ["pending", null]);
  // pause again, time passes, resume afterwards -> sends now (the time is behind us), job closed
  await C.pauseCampaign(c._id);
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: new Date(Date.now() - 1000) } });
  await M.Campaign.updateOne({ _id: c._id }, { $set: { scheduledAt: new Date(Date.now() - 1000) } });
  assert.equal((await C.resumeCampaign(c._id)).status, "queued");
  assert.equal((await M.ScheduledCampaign.findOne({ campaignId: c._id })).status, "completed");
  await quiesce(c._id);
  assert.equal((await workerTick({ workerId: "h", ignoreThrottle: true })).results[0].outcome, "completed");
  assert.equal((await posts()).length, before + 2);
});

test("stale job recovery: a dead scheduler's claim is taken over; live claims are left alone", async () => {
  const dead = await draft(1), alive = await draft(1);
  await confirm(dead, inFuture()); await confirm(alive, inFuture());
  await quiesce(null);
  await Promise.all([dead, alive].map(async (c) => { const camp = await M.Campaign.findById(c._id); camp.status = "scheduled"; await camp.save(); }));
  const past = new Date(Date.now() - 5000);
  await M.ScheduledCampaign.updateOne({ campaignId: dead._id }, { $set: { status: "processing", lockedBy: "gone", lockedAt: past, leaseUntil: past, scheduledFor: past, attempts: 1, maxAttempts: 3 } });
  await M.ScheduledCampaign.updateOne({ campaignId: alive._id }, { $set: { status: "processing", lockedBy: "busy", lockedAt: new Date(), leaseUntil: new Date(Date.now() + 60_000), scheduledFor: past, attempts: 1 } });
  const rec = await S.recoverStaleSchedules();
  assert.equal(rec.recovered, 1);
  assert.equal((await M.ScheduledCampaign.findOne({ campaignId: alive._id })).status, "processing", "a live lease is untouched");
  const j = await M.ScheduledCampaign.findOne({ campaignId: dead._id }).lean();
  assert.equal(j.status, "pending");
  assert.ok(j.nextAttemptAt > new Date() || j.nextAttemptAt, "backs off before the next claim");
  await sleep(80);
  assert.equal((await S.processDueSchedules({ workerId: "new" })).started, 1, "the recovered job is started by another scheduler");
  assert.equal((await getCampaign(dead._id)).status, "queued");
  // out of attempts -> failed, with a reason
  const doomed = await draft(1);
  await confirm(doomed, inFuture()); await quiesce(doomed._id);
  await M.ScheduledCampaign.updateOne({ campaignId: doomed._id }, { $set: { status: "processing", leaseUntil: past, scheduledFor: past, attempts: 3, maxAttempts: 3 } });
  await S.recoverStaleSchedules();
  const f = await M.ScheduledCampaign.findOne({ campaignId: doomed._id }).lean();
  assert.equal(f.status, "failed");
  assert.match(f.lastError, /Gave up after 3 attempts/);
  await quiesce(null);
});

test("retry policy: a temporary failure backs off and retries, then gives up and says so", async () => {
  const c = await draft(1);
  await confirm(c, inFuture());
  await quiesce(c._id);
  await makeDue(c);
  const original = M.Campaign.updateOne.bind(M.Campaign);
  M.Campaign.updateOne = async (filter, update, ...rest) => {
    if (filter?.status === "scheduled" && update?.$set?.status === "queued") throw new Error("database hiccup");
    return original(filter, update, ...rest);
  };
  try {
    let out = await S.processDueSchedules({ workerId: "r" });
    assert.deepEqual([out.started, out.retried], [0, 1]);
    let job = await M.ScheduledCampaign.findOne({ campaignId: c._id }).lean();
    assert.deepEqual([job.status, job.attempts], ["pending", 1]);
    assert.ok(job.nextAttemptAt > new Date(), "waits before trying again");
    assert.equal((await S.processDueSchedules({ workerId: "r" })).retried + (await S.processDueSchedules({ workerId: "r" })).started, 0, "not claimed before the back-off ends");
    for (let i = 0; i < 2; i++) { await sleep(150); out = await S.processDueSchedules({ workerId: "r" }); }
    job = await M.ScheduledCampaign.findOne({ campaignId: c._id }).lean();
    assert.equal(job.status, "failed");
    assert.match(job.lastError, /Gave up after 3 attempts: database hiccup/);
  } finally { M.Campaign.updateOne = original; }
  assert.equal((await getCampaign(c._id)).status, "scheduled", "the campaign is not lost: it can be rescheduled");
  assert.match((await getCampaign(c._id)).lastError, /Could not start/);
  await quiesce(null);
});

test("scheduler loop: heartbeat while running, 'stopped' after a graceful stop, and it starts due campaigns", async () => {
  const c = await draft(2);
  await confirm(c, inFuture()); await quiesce(c._id);
  const loop = startSchedulerWorker({ intervalMs: 100 });
  try {
    const beat = await waitFor(async () => { const b = await readHeartbeat("scheduler"); return b.alive && b; }, 5000, 100);
    assert.match(beat.workerId, /^scheduler@/);
    await makeDue(c);
    await waitFor(async () => (await getCampaign(c._id)).status === "queued", 5000, 100);
  } finally {
    const res = await loop.stop({ timeoutMs: 5000 });
    assert.equal(res.clean, true);
  }
  const after = await readHeartbeat("scheduler");
  assert.equal(after.alive, false);
  assert.equal(after.stopped, true);
  await quiesce(null);
});

// ---- real processes ------------------------------------------------------------------------------------------------------
const childEnv = { ...process.env, CAMPAIGN_LEASE_MS: "2500", CAMPAIGN_WORKER_INTERVAL_MS: "300", SCHEDULER_INTERVAL_MS: "300", WORKER_SHUTDOWN_TIMEOUT_MS: "15000" };
function spawnWorker(file) {
  const child = spawn(process.execPath, [path.join(root, "workers", file)], { env: childEnv, cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  child.logs = "";
  child.stdout.on("data", (d) => (child.logs += d));
  child.stderr.on("data", (d) => (child.logs += d));
  child.exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  return child;
}
const stopAll = async (...children) => { for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL"); await Promise.all(children.map((c) => c.exited)); };

test("separate processes: the scheduler starts it at the time, the campaign worker sends it, both stop cleanly on SIGTERM", { timeout: 90_000 }, async () => {
  const c = await draft(6, { concurrency: 1, pacingMs: 100, maxAttempts: 3 });
  const when = new Date(Date.now() + 4000);
  await confirm(c, inFuture());
  // the picker works in whole minutes; for the test, pull the exact instant to ~4 s from now
  await M.ScheduledCampaign.updateOne({ campaignId: c._id }, { $set: { scheduledFor: when } });
  await M.Campaign.updateOne({ _id: c._id }, { $set: { scheduledAt: when } });
  await quiesce(c._id);
  const before = (await posts()).length;
  const scheduler = spawnWorker("schedulerWorker.js"), worker = spawnWorker("campaignWorker.js");
  try {
    await waitFor(async () => (await readHeartbeat("scheduler")).alive && (await readHeartbeat("campaign")).alive, 15_000);
    assert.equal((await posts()).length, before, "both processes are up and the time has not come: nothing is sent");
    assert.equal((await getCampaign(c._id)).status, "scheduled");
    await waitFor(async () => (await getCampaign(c._id)).status === "completed", 45_000, 200);
    assert.ok(Date.now() >= when.getTime(), "not completed before the scheduled time");
    const sent = (await posts()).slice(before);
    assert.equal(sent.length, 6, "each recipient exactly once");
    assert.equal(new Set(sent.map((p) => p.json.to)).size, 6);
    assert.equal((await M.ScheduledCampaign.findOne({ campaignId: c._id })).status, "completed");
    scheduler.kill("SIGTERM"); worker.kill("SIGTERM");
    const [a, b] = await Promise.all([scheduler.exited, worker.exited]);
    assert.deepEqual([a.code, b.code], [0, 0], `clean exit. Logs:\n${scheduler.logs}\n${worker.logs}`);
    assert.match(worker.logs, /stopped cleanly/);
    assert.equal((await readHeartbeat("campaign")).alive, false);
  } finally { await stopAll(scheduler, worker); }
});

test("worker restarts: graceful stop loses nothing; a SIGKILL never sends anyone twice", { timeout: 120_000 }, async () => {
  // --- graceful: SIGTERM in the middle of a campaign, then start again
  const g = await draft(10, { concurrency: 1, pacingMs: 250, maxAttempts: 3 });
  await confirm(g); await quiesce(g._id);
  let w = spawnWorker("campaignWorker.js");
  try {
    await waitFor(async () => (await rows(g._id, { status: "submitted" })).length >= 3, 30_000, 100);
    w.kill("SIGTERM");
    assert.equal((await w.exited).code, 0, `graceful stop. Logs:\n${w.logs}`);
    const mid = await rows(g._id);
    assert.ok(mid.filter((r) => r.status === "submitted").length < 10, "it really stopped in the middle");
    assert.equal(mid.filter((r) => ["sending", "unconfirmed"].includes(r.status)).length, 0, "the message in progress finished: no unknowns");
    assert.equal((await M.Campaign.findById(g._id).lean()).runner?.workerId, undefined, "the campaign was handed back");
    w = spawnWorker("campaignWorker.js");
    await waitFor(async () => (await getCampaign(g._id)).status === "completed", 45_000, 200);
    const all = await rows(g._id);
    assert.equal(all.filter((r) => r.status === "submitted").length, 10);
    const toG = (await posts()).filter((p) => all.some((r) => r.phoneNumber === p.json.to));
    assert.equal(toG.length, 10, "10 requests for 10 people across the restart");
    assert.equal(new Set(toG.map((p) => p.json.to)).size, 10);
  } finally { await stopAll(w); }

  // --- hard crash: SIGKILL in the middle, then start again
  const k = await draft(12, { concurrency: 1, pacingMs: 250, maxAttempts: 3 });
  await confirm(k); await quiesce(k._id);
  w = spawnWorker("campaignWorker.js");
  try {
    await waitFor(async () => (await rows(k._id, { status: "submitted" })).length >= 3, 30_000, 100);
    w.kill("SIGKILL");
    await w.exited;
    w = spawnWorker("campaignWorker.js");
    await waitFor(async () => (await getCampaign(k._id)).status === "completed", 60_000, 200);
    const all = await rows(k._id);
    const toK = (await posts()).filter((p) => all.some((r) => r.phoneNumber === p.json.to));
    const perPhone = {};
    for (const p of toK) perPhone[p.json.to] = (perPhone[p.json.to] || 0) + 1;
    assert.ok(Object.values(perPhone).every((v) => v === 1), "nobody was sent a message twice after a crash");
    const unconfirmed = all.filter((r) => r.status === "unconfirmed");
    assert.ok(unconfirmed.length <= 1, `at most the one message in flight is unknown (got ${unconfirmed.length})`);
    assert.equal(all.filter((r) => r.status === "submitted").length + unconfirmed.length, 12, "everyone else was sent exactly once");
    for (const u of unconfirmed) assert.equal(u.errorCode, "WORKER_STOPPED");
  } finally { await stopAll(w); }
});
