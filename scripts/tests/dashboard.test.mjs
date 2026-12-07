/** Dashboard API tests: numbers must come from MongoDB. Uses the seed script for demo data. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { Campaign, Contact, ContactGroup, MessageLog, ActivityLog, LoginAttempt } from "../../src/models/index.js";
import { req, login, ensureTestAdmin } from "./helpers.mjs";

let cookie;
const q = (obj) => new URLSearchParams(obj).toString();
const seed = (...args) => execFileSync("node", ["--env-file=.env.local", "scripts/seed-demo.mjs", ...args], { encoding: "utf8" });

before(async () => {
  await ensureTestAdmin();
  await LoginAttempt.deleteMany({});
  seed("--remove");
  await Promise.all([Contact, ContactGroup, Campaign, MessageLog].map((M) => M.deleteMany({})));
  ({ cookie } = await login());
  assert.ok(cookie);
});
after(async () => {
  seed("--remove");
  await disconnectDB();
});

test("empty database: zeros, empty arrays, zero-filled series, no demo flag", async () => {
  const stats = (await req(`/api/dashboard/stats?${q({ range: "30d" })}`, { cookie })).json;
  assert.deepEqual(Object.values(stats.cards).filter((v) => typeof v === "number" && v !== 0), []);
  assert.equal(stats.containsDemoData, false);
  assert.equal(stats.cards.nextScheduledAt, null);
  const charts = (await req(`/api/dashboard/charts?${q({ range: "30d" })}`, { cookie })).json;
  assert.equal(charts.messagePerformance.length, 30, "one point per day, zero-filled");
  assert.ok(charts.messagePerformance.every((r) => r.sent === 0));
  assert.deepEqual(charts.campaignPerformance, []);
  assert.deepEqual(charts.statusDistribution, []);
  const recent = (await req("/api/dashboard/recent", { cookie })).json;
  assert.deepEqual(recent.campaigns, []);
});

test("with demo data: API numbers equal independent database calculations", async () => {
  seed();
  const stats = (await req(`/api/dashboard/stats?${q({ range: "90d" })}`, { cookie })).json;
  const c = stats.cards;
  assert.equal(stats.containsDemoData, true);
  assert.equal(c.totalContacts, await Contact.countDocuments({ status: { $ne: "archived" } }));
  assert.equal(c.totalContacts, 60);
  assert.equal(c.optedInContacts, await Contact.countDocuments({ whatsappOptIn: true, status: "active" }));
  assert.equal(c.totalCampaigns, 6);
  assert.equal(c.scheduledCampaigns, 1);
  assert.ok(c.nextScheduledAt);

  const by = Object.fromEntries((await MessageLog.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])).map((r) => [r._id, r.n]));
  assert.equal(c.messagesRead, by.read);
  assert.equal(c.messagesDelivered, by.delivered + by.read);
  assert.equal(c.messagesSent, by.sent + by.delivered + by.read);
  assert.equal(c.messagesFailed, by.failed);
  assert.ok(c.messagesSent >= c.messagesDelivered && c.messagesDelivered >= c.messagesRead);
  assert.equal(stats.delivery.deliveryRate, Math.round((c.messagesDelivered / c.messagesSent) * 1000) / 10);

  const charts = (await req(`/api/dashboard/charts?${q({ range: "90d" })}`, { cookie })).json;
  assert.equal(charts.messagePerformance.length, 90);
  const sum = (k) => charts.messagePerformance.reduce((s, r) => s + r[k], 0);
  assert.equal(sum("sent"), c.messagesSent);
  assert.equal(sum("failed"), c.messagesFailed);
  assert.equal(charts.contactGrowth.at(-1).total, c.totalContacts, "growth ends at the real total");
  assert.equal(charts.contactGrowth.reduce((s, r) => s + r.newContacts, 0), 60);
  assert.equal(charts.statusDistribution.reduce((s, r) => s + r.count, 0), c.totalCampaigns);
  assert.ok(charts.campaignPerformance.length > 0 && charts.campaignPerformance.length <= 8);
  assert.ok(!charts.campaignPerformance.some((x) => x.status === "draft"));

  const recent = (await req("/api/dashboard/recent", { cookie })).json;
  assert.equal(recent.campaigns.length, 5);
  assert.ok(recent.campaigns.every((x) => x.isDemo && x.name.startsWith("[DEMO]")), "demo rows are labelled");
  assert.ok(recent.activity.length >= 1);
  assert.ok(new Date(recent.campaigns[0].createdAt) >= new Date(recent.campaigns[1].createdAt), "newest first");
});

test("date filters change the numbers", async () => {
  const wide = (await req(`/api/dashboard/stats?${q({ range: "90d" })}`, { cookie })).json.cards;
  const week = (await req(`/api/dashboard/stats?${q({ range: "7d" })}`, { cookie })).json.cards;
  const today = (await req(`/api/dashboard/stats?${q({ range: "today" })}`, { cookie })).json;
  assert.ok(week.messagesSent < wide.messagesSent, "7d < 90d");
  assert.ok(today.cards.messagesSent <= week.messagesSent);
  assert.equal(today.range.bucket, "hour");
  const hourly = (await req(`/api/dashboard/charts?${q({ range: "today" })}`, { cookie })).json;
  assert.equal(hourly.messagePerformance.length, 24);

  const to = today.range.to;
  const custom = (await req(`/api/dashboard/stats?${q({ range: "custom", from: "2000-01-01", to: "2000-01-31" })}`, { cookie })).json;
  assert.equal(custom.cards.messagesSent, 0);
  assert.equal(custom.cards.totalContacts, 60, "contact totals are all-time");
  const customCharts = (await req(`/api/dashboard/charts?${q({ range: "custom", from: "2000-01-01", to: "2000-01-31" })}`, { cookie })).json;
  assert.equal(customCharts.messagePerformance.length, 31);
  assert.ok(to);
});

test("invalid filters are rejected with 400", async () => {
  for (const params of [{ range: "forever" }, { range: "custom" }, { range: "custom", from: "2026-02-31", to: "2026-03-01" }, { range: "custom", from: "2026-05-02", to: "2026-05-01" }, { range: "custom", from: "2020-01-01", to: "2026-01-01" }, { range: "custom", from: "abc", to: "def" }]) {
    const res = await req(`/api/dashboard/stats?${q(params)}`, { cookie });
    assert.equal(res.status, 400, JSON.stringify(params));
    assert.ok(res.json.error);
  }
});

test("removing demo data returns the dashboard to zero", async () => {
  seed("--remove");
  const stats = (await req(`/api/dashboard/stats?${q({ range: "90d" })}`, { cookie })).json;
  assert.equal(stats.containsDemoData, false);
  assert.equal(stats.cards.totalContacts, 0);
  assert.equal(stats.cards.messagesSent, 0);
  assert.equal(await ActivityLog.countDocuments({ isDemo: true }), 0);
});
