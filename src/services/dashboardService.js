import { connectDB } from "../lib/db/connect.js";
import { badRequest } from "../lib/errors.js";
import { resolveRange } from "../lib/utils/dateRange.js";
import { ActivityLog, Campaign, Contact, MessageLog } from "../models/index.js";

/**
 * Every number here is computed from MongoDB. Nothing is hardcoded.
 * Message counters are cumulative: sent includes delivered and read, delivered includes read.
 */
export function parseRange(params = {}) {
  try {
    return resolveRange(params);
  } catch (error) {
    throw badRequest(error.message);
  }
}

const NOT_ARCHIVED = { status: { $ne: "archived" } };
const ratio = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

function foldStatuses(byStatus) {
  const n = (s) => byStatus[s] || 0;
  const read = n("read");
  const delivered = n("delivered") + read;
  const sent = n("sent") + delivered;
  return { sent, delivered, read, failed: n("failed") };
}

async function anyDemoData() {
  const checks = await Promise.all([Contact.exists({ isDemo: true }), Campaign.exists({ isDemo: true }), MessageLog.exists({ isDemo: true })]);
  return checks.some(Boolean);
}

export async function getStats(params) {
  const range = parseRange(params);
  await connectDB();
  const { start, end } = range;

  const [totalContacts, newContacts, optedIn, totalCampaigns, scheduled, nextScheduled, statusRows, containsDemoData] = await Promise.all([
    Contact.countDocuments(NOT_ARCHIVED),
    Contact.countDocuments({ ...NOT_ARCHIVED, createdAt: { $gte: start, $lt: end } }),
    Contact.countDocuments({ whatsappOptIn: true, status: "active" }),
    Campaign.countDocuments({ createdAt: { $gte: start, $lt: end } }),
    Campaign.countDocuments({ status: "scheduled" }),
    Campaign.findOne({ status: "scheduled", scheduledAt: { $gt: new Date() } }).sort({ scheduledAt: 1 }).select("scheduledAt").lean(),
    MessageLog.aggregate([{ $match: { direction: "outbound", timestamp: { $gte: start, $lt: end } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    anyDemoData(),
  ]);

  const messages = foldStatuses(Object.fromEntries(statusRows.map((row) => [row._id, row.count])));
  return {
    range: { range: range.range, from: range.from, to: range.to, bucket: range.bucket, timezone: range.timezone },
    cards: {
      totalContacts,
      newContacts,
      optedInContacts: optedIn,
      optInRate: ratio(optedIn, totalContacts),
      totalCampaigns,
      messagesSent: messages.sent,
      messagesDelivered: messages.delivered,
      messagesRead: messages.read,
      messagesFailed: messages.failed,
      scheduledCampaigns: scheduled,
      nextScheduledAt: nextScheduled?.scheduledAt ?? null,
    },
    delivery: {
      deliveryRate: ratio(messages.delivered, messages.sent),
      readRate: ratio(messages.read, messages.delivered),
      failureRate: ratio(messages.failed, messages.sent + messages.failed),
    },
    containsDemoData,
  };
}

export async function getCharts(params) {
  const range = parseRange(params);
  await connectDB();
  const { start, end, keys, timezone, bucket } = range;
  const format = bucket === "hour" ? "%H" : "%Y-%m-%d";
  const label = { $dateToString: { format, date: "$timestamp", timezone } };

  const [logRows, campaigns, growthRows, baseline, statusRows] = await Promise.all([
    MessageLog.aggregate([
      { $match: { direction: "outbound", timestamp: { $gte: start, $lt: end } } },
      { $group: { _id: { bucket: label, status: "$status" }, count: { $sum: 1 } } },
    ]),
    Campaign.find({ createdAt: { $gte: start, $lt: end }, status: { $ne: "draft" } })
      .sort({ createdAt: -1 })
      .limit(8)
      .select("name status sentCount deliveredCount readCount failedCount")
      .lean(),
    Contact.aggregate([
      { $match: { ...NOT_ARCHIVED, createdAt: { $gte: start, $lt: end } } },
      { $group: { _id: { $dateToString: { format, date: "$createdAt", timezone } }, count: { $sum: 1 } } },
    ]),
    Contact.countDocuments({ ...NOT_ARCHIVED, createdAt: { $lt: start } }),
    Campaign.aggregate([{ $match: { createdAt: { $gte: start, $lt: end } } }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
  ]);

  const perBucket = new Map(keys.map((key) => [key, {}]));
  for (const row of logRows) {
    const slot = perBucket.get(row._id.bucket);
    if (slot) slot[row._id.status] = (slot[row._id.status] || 0) + row.count;
  }
  const messagePerformance = keys.map((key) => ({ key, ...foldStatuses(perBucket.get(key)) }));

  const added = new Map(growthRows.map((row) => [row._id, row.count]));
  let running = baseline;
  const contactGrowth = keys.map((key) => {
    const newContacts = added.get(key) || 0;
    running += newContacts;
    return { key, newContacts, total: running };
  });

  return {
    range: { from: range.from, to: range.to, bucket, timezone },
    messagePerformance,
    campaignPerformance: campaigns.reverse().map((c) => ({ id: String(c._id), name: c.name, status: c.status, sent: c.sentCount, delivered: c.deliveredCount, read: c.readCount, failed: c.failedCount })),
    contactGrowth,
    statusDistribution: statusRows.map((row) => ({ status: row._id, count: row.count })).sort((a, b) => b.count - a.count),
  };
}

export async function getRecent({ campaignLimit = 5, activityLimit = 8 } = {}) {
  await connectDB();
  const [campaigns, activity] = await Promise.all([
    Campaign.find({}).sort({ createdAt: -1 }).limit(campaignLimit).select("name status campaignType messageType totalRecipients sentCount deliveredCount failedCount scheduledAt createdAt isDemo").lean(),
    ActivityLog.find({}).sort({ createdAt: -1 }).limit(activityLimit).select("action description tone createdAt isDemo").lean(),
  ]);
  return {
    campaigns: campaigns.map((c) => ({ id: String(c._id), name: c.name, status: c.status, type: c.campaignType, recipients: c.totalRecipients, sent: c.sentCount, delivered: c.deliveredCount, failed: c.failedCount, scheduledAt: c.scheduledAt, createdAt: c.createdAt, isDemo: c.isDemo })),
    activity: activity.map((a) => ({ id: String(a._id), action: a.action, description: a.description, tone: a.tone, createdAt: a.createdAt, isDemo: a.isDemo })),
  };
}
