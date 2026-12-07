import { connectDB } from "../db/connect.js";
import { Admin, Session } from "../../models/index.js";
import { signSessionToken, verifySessionToken, sessionTtlMs } from "./token.js";

/** Creates the server-side session and the signed token for the cookie. */
export async function createSession({ admin, remember, ip, userAgent }) {
  await connectDB();
  const expiresAt = new Date(Date.now() + sessionTtlMs(remember));
  const session = await Session.create({ adminId: admin._id, remember: Boolean(remember), expiresAt, ipAddress: ip ?? "", userAgent: String(userAgent ?? "").slice(0, 300) });
  const token = await signSessionToken({ sessionId: session._id, adminId: admin._id, expiresAt });
  return { token, expiresAt, session };
}

/**
 * Full server-side check: signature + expiry (token), then the session must still exist
 * (not logged out / revoked) and the admin must still be active.
 * @returns {{ ok: true, admin, session } | { ok: false, reason: string }}
 */
export async function resolveSession(token) {
  const verified = await verifySessionToken(token);
  if (!verified.ok) return verified;

  await connectDB();
  const session = await Session.findOne({ _id: verified.sid, adminId: verified.aid, expiresAt: { $gt: new Date() } }).lean();
  if (!session) return { ok: false, reason: "revoked" };

  const admin = await Admin.findById(verified.aid).lean();
  if (!admin || !admin.isActive) return { ok: false, reason: "inactive" };

  return { ok: true, admin, session };
}

export async function destroySession(sessionId) {
  await connectDB();
  await Session.deleteOne({ _id: sessionId });
}

export async function destroyOtherSessions(adminId, keepSessionId) {
  await connectDB();
  await Session.deleteMany({ adminId, _id: { $ne: keepSessionId } });
}

export const publicAdmin = (admin) => ({
  id: String(admin._id),
  name: admin.name,
  email: admin.email,
  role: admin.role,
  lastLoginAt: admin.lastLoginAt ?? null,
  createdAt: admin.createdAt ?? null,
});
