import { connectDB } from "../lib/db/connect.js";
import { paginate, parseSort } from "../lib/db/paginate.js";
import { badRequest, normalizeDbError } from "../lib/errors.js";
import { MessageLog } from "../models/index.js";

const SORT_FIELDS = ["timestamp", "status"];
const RANK = { queued: 0, submitted: 1, sent: 2, delivered: 3, read: 4 };

export async function createLog(data = {}) {
  await connectDB();
  try {
    return (await MessageLog.create(data)).toObject();
  } catch (error) {
    throw normalizeDbError(error);
  }
}

export async function listLogs({ page, limit, campaignId, phoneNumber, status, direction, from, to, sort } = {}) {
  await connectDB();
  const filter = {};
  if (campaignId) filter.campaignId = campaignId;
  if (phoneNumber) filter.phoneNumber = String(phoneNumber).replace(/\D/g, "");
  if (status) filter.status = status;
  if (direction) filter.direction = direction;
  if (from || to) {
    filter.timestamp = {};
    if (from) filter.timestamp.$gte = new Date(from);
    if (to) filter.timestamp.$lt = new Date(to);
  }
  return paginate(MessageLog, filter, { page, limit, sort: parseSort(sort, SORT_FIELDS, { timestamp: -1 }) });
}

/** Forward-only status change for outbound messages. Late or duplicate webhook events are ignored. */
export async function updateStatusByMessageId(messageId, status, errorCode, errorMessage) {
  if (!messageId) throw badRequest("messageId is required");
  await connectDB();
  let allowedFrom;
  if (status === "failed") allowedFrom = ["queued", "submitted", "sent"];
  else if (status in RANK) allowedFrom = Object.keys(RANK).filter((s) => RANK[s] < RANK[status]);
  else throw badRequest("Unknown status");
  const set = { status };
  if (errorCode) set.errorCode = errorCode;
  if (errorMessage) set.errorMessage = String(errorMessage).slice(0, 300);
  return MessageLog.findOneAndUpdate({ messageId, direction: "outbound", status: { $in: allowedFrom } }, { $set: set }, { returnDocument: "after" }).lean();
}

/** Counts outbound messages per status in [start, end). Used by the dashboard. */
export async function countByStatus({ start, end }) {
  await connectDB();
  const rows = await MessageLog.aggregate([
    { $match: { direction: "outbound", timestamp: { $gte: start, $lt: end } } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((row) => [row._id, row.count]));
}
