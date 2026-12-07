import { adminRoute, json, jsonError, readJson } from "@/lib/auth/guard";
import { hashPassword, passwordProblems, verifyPassword } from "@/lib/auth/password";
import { clearFailures, getClientIp, lockedForSeconds, passwordKeys, recordFailure } from "@/lib/auth/rateLimit";
import { destroyOtherSessions } from "@/lib/auth/session";
import { Admin } from "@/models";
import { logActivity } from "@/services/activityService";

export const POST = adminRoute(async (request, { admin, session }) => {
  const body = await readJson(request, 4096);
  const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
  const next = typeof body.newPassword === "string" ? body.newPassword : "";
  const confirm = typeof body.confirmPassword === "string" ? body.confirmPassword : "";

  const fields = {};
  if (!current) fields.currentPassword = "Enter your current password";
  const problems = passwordProblems(next, { email: admin.email, name: admin.name });
  if (problems.length) fields.newPassword = problems.join(". ");
  else if (next === current) fields.newPassword = "New password must be different from the current one";
  if (!fields.newPassword && next !== confirm) fields.confirmPassword = "Passwords do not match";
  if (Object.keys(fields).length) return jsonError(400, "Please correct the highlighted fields", { code: "VALIDATION_ERROR", fields });

  const keys = passwordKeys(admin._id);
  const wait = await lockedForSeconds(keys);
  if (wait > 0) {
    return json({ error: `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, code: "RATE_LIMITED", retryAfter: wait }, 429, { "Retry-After": String(wait) });
  }

  const record = await Admin.findById(admin._id).select("+passwordHash");
  if (!(await verifyPassword(current, record.passwordHash))) {
    await recordFailure(keys);
    return jsonError(400, "Please correct the highlighted fields", { code: "VALIDATION_ERROR", fields: { currentPassword: "Current password is incorrect" } });
  }

  await clearFailures(keys);
  record.passwordHash = await hashPassword(next);
  record.passwordChangedAt = new Date();
  await record.save();
  // Every other device is signed out; this one stays signed in.
  await destroyOtherSessions(admin._id, session._id);
  await logActivity({ actorId: admin._id, action: "auth.password_changed", description: "Password changed", tone: "warning", ipAddress: getClientIp(request) });
  return json({ ok: true, message: "Password updated. Other devices were signed out." });
});
