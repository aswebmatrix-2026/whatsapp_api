import { createHash } from "node:crypto";
import { connectDB } from "../db/connect.js";
import { LoginAttempt } from "../../models/index.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const num = (value, fallback) => Number(value) || fallback;

export const limits = () => ({
  maxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 5),
  windowMs: num(process.env.LOGIN_WINDOW_MINUTES, 15) * 60_000,
});

/** Client IP. X-Forwarded-For is only trusted when TRUST_PROXY=true (behind your own reverse proxy). */
export function getClientIp(request) {
  if (process.env.TRUST_PROXY === "true") {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) return forwarded.split(",")[0].trim().slice(0, 64);
  }
  return request.headers.get("x-real-ip")?.slice(0, 64) || "unknown";
}

/** Builds the counters to use: one per (email + ip), and a looser one per ip. */
export function loginKeys(email, ip) {
  const { maxAttempts } = limits();
  return [
    { key: hash(`login:acct:${email}|${ip}`), max: maxAttempts },
    { key: hash(`login:ip:${ip}`), max: maxAttempts * 4 },
  ];
}

/** @returns {Promise<number>} seconds until the lock ends, or 0 when not locked */
export async function lockedForSeconds(keys) {
  await connectDB();
  const now = new Date();
  const locks = await LoginAttempt.find({ key: { $in: keys.map((k) => k.key) }, lockedUntil: { $gt: now } }).lean();
  if (!locks.length) return 0;
  return Math.ceil(Math.max(...locks.map((l) => l.lockedUntil.getTime() - now.getTime())) / 1000);
}

/** Records one failed attempt atomically; locks the key once `max` is reached inside the window. */
export async function recordFailure(keys) {
  await connectDB();
  const { windowMs } = limits();
  const now = new Date();
  await Promise.all(
    keys.map(({ key, max }) =>
      LoginAttempt.findOneAndUpdate(
        { key },
        [
          {
            $set: {
              _expired: { $lte: [{ $ifNull: ["$windowEndsAt", new Date(0)] }, now] },
            },
          },
          {
            $set: {
              attempts: { $cond: ["$_expired", 1, { $add: [{ $ifNull: ["$attempts", 0] }, 1] }] },
              windowEndsAt: { $cond: ["$_expired", new Date(now.getTime() + windowMs), "$windowEndsAt"] },
              lockedUntil: { $cond: ["$_expired", null, { $ifNull: ["$lockedUntil", null] }] },
            },
          },
          {
            $set: {
              lockedUntil: { $cond: [{ $gte: ["$attempts", max] }, new Date(now.getTime() + windowMs), "$lockedUntil"] },
              expiresAt: new Date(now.getTime() + windowMs * 2),
            },
          },
          { $unset: "_expired" },
        ],
        { upsert: true, updatePipeline: true },
      ),
    ),
  );
}

export async function clearFailures(keys) {
  await connectDB();
  await LoginAttempt.deleteMany({ key: { $in: keys.map((k) => k.key) } });
}

/** Separate counter for the change-password form (stops guessing the current password). */
export const passwordKeys = (adminId) => [{ key: hash(`pw:${adminId}`), max: limits().maxAttempts }];

/** Generic per-admin counter for sensitive actions, e.g. actionKeys("test-send", adminId, 10). */
export const actionKeys = (name, id, max) => [{ key: hash(`action:${name}:${id}`), max }];
