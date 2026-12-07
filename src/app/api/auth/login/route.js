import { connectDB } from "@/lib/db/connect";
import { Admin } from "@/models";
import { checkCsrf, handleError, json, jsonError, readJson } from "@/lib/auth/guard";
import { verifyPassword } from "@/lib/auth/password";
import { clearFailures, getClientIp, lockedForSeconds, loginKeys, recordFailure } from "@/lib/auth/rateLimit";
import { createSession, publicAdmin } from "@/lib/auth/session";
import { cookieOptions, getCookieName } from "@/lib/auth/token";
import { logActivity } from "@/services/activityService";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const INVALID = "Invalid email or password";

export async function POST(request) {
  try {
    const blocked = checkCsrf(request);
    if (blocked) return blocked;

    const body = await readJson(request, 4096);
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const remember = body.remember === true;

    const fields = {};
    if (!email || email.length > 254 || !EMAIL.test(email)) fields.email = "Enter a valid email address";
    if (!password) fields.password = "Enter your password";
    else if (password.length > 128) fields.password = "Password is too long";
    if (Object.keys(fields).length) return jsonError(400, "Please correct the highlighted fields", { code: "VALIDATION_ERROR", fields });

    await connectDB();
    const ip = getClientIp(request);
    const keys = loginKeys(email, ip);

    const wait = await lockedForSeconds(keys);
    if (wait > 0) {
      return json(
        { error: `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, code: "RATE_LIMITED", retryAfter: wait },
        429,
        { "Retry-After": String(wait) },
      );
    }

    const admin = await Admin.findOne({ email }).select("+passwordHash");
    // Always run bcrypt, even for unknown emails, so timing does not reveal which emails exist.
    const passwordOk = await verifyPassword(password, admin?.passwordHash);

    if (!admin || !admin.isActive || !passwordOk) {
      await recordFailure(keys);
      await logActivity({ action: "auth.login_failed", description: "Failed sign-in attempt", tone: "warning", ipAddress: ip });
      return jsonError(401, INVALID, { code: "INVALID_CREDENTIALS" });
    }

    await clearFailures(keys);
    const { token, expiresAt } = await createSession({ admin, remember, ip, userAgent: request.headers.get("user-agent") });
    admin.lastLoginAt = new Date();
    await admin.save();
    await logActivity({ actorId: admin._id, action: "auth.login", description: `${admin.name} signed in`, tone: "primary", ipAddress: ip });

    const response = json({ admin: publicAdmin(admin), expiresAt });
    response.cookies.set(getCookieName(), token, cookieOptions(expiresAt, remember));
    return response;
  } catch (error) {
    return handleError(error);
  }
}
