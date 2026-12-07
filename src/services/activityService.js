import { connectDB } from "../lib/db/connect.js";
import { ActivityLog } from "../models/index.js";

/**
 * Writes an audit entry. It never throws: a failed log must not break the action being logged.
 * Do not pass passwords, tokens or full request bodies in `metadata`.
 */
export async function logActivity({ actorId = null, action, description, tone = "info", entityType, entityId, metadata, ipAddress } = {}) {
  try {
    await connectDB();
    return await ActivityLog.create({ actorId, action, description, tone, entityType, entityId, metadata, ipAddress });
  } catch (error) {
    console.error("[activity] could not write log:", error.message);
    return null;
  }
}

export async function listActivity({ limit = 10, action } = {}) {
  await connectDB();
  const filter = action ? { action } : {};
  return ActivityLog.find(filter).sort({ createdAt: -1 }).limit(Math.min(50, Math.max(1, limit))).lean();
}

/** History for one record (for example one contact), newest first. */
export async function listEntityActivity(entityType, entityId, { limit = 50 } = {}) {
  await connectDB();
  return ActivityLog.find({ entityType, entityId }).sort({ createdAt: -1 }).limit(Math.min(200, Math.max(1, limit))).select("action description tone createdAt").lean();
}
