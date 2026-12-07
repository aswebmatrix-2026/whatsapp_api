import { SignJWT, jwtVerify, errors } from "jose";

/** Edge/Node safe: depends only on `jose`, so the proxy can import it. */
const ISSUER = "as-whatsapp-manager";

export function isCookieSecure() {
  if (process.env.AUTH_COOKIE_SECURE === "false") return false;
  return process.env.NODE_ENV === "production" || process.env.AUTH_COOKIE_SECURE === "true";
}

// "__Host-" cookies must be Secure, Path=/ and have no Domain, which stops subdomain overwrite attacks.
export const getCookieName = () => (isCookieSecure() ? "__Host-aswm_session" : "aswm_session");

function getSecret() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must be set and at least 32 characters long");
  return new TextEncoder().encode(secret);
}

export const sessionTtlMs = (remember) =>
  remember ? (Number(process.env.SESSION_REMEMBER_DAYS) || 30) * 86_400_000 : (Number(process.env.SESSION_TTL_HOURS) || 8) * 3_600_000;

export async function signSessionToken({ sessionId, adminId, expiresAt }) {
  return new SignJWT({ sid: String(sessionId), aid: String(adminId) })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(getSecret());
}

/** @returns {{ ok: true, sid: string, aid: string } | { ok: false, reason: 'missing'|'expired'|'invalid' }} */
export async function verifySessionToken(token) {
  if (!token) return { ok: false, reason: "missing" };
  try {
    const { payload } = await jwtVerify(token, getSecret(), { issuer: ISSUER, algorithms: ["HS256"] });
    if (!payload.sid || !payload.aid) return { ok: false, reason: "invalid" };
    return { ok: true, sid: payload.sid, aid: payload.aid };
  } catch (error) {
    return { ok: false, reason: error instanceof errors.JWTExpired ? "expired" : "invalid" };
  }
}

export function cookieOptions(expiresAt, remember) {
  return {
    httpOnly: true,
    secure: isCookieSecure(),
    sameSite: "lax",
    path: "/",
    // Without "remember" the cookie is a browser-session cookie; the server still enforces the expiry.
    ...(remember ? { expires: expiresAt } : {}),
  };
}

export const expiredCookieOptions = () => ({ httpOnly: true, secure: isCookieSecure(), sameSite: "lax", path: "/", maxAge: 0 });

/** Only same-site relative paths are allowed after login (prevents open redirects). */
export function safeNextPath(value, fallback = "/dashboard") {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\") || value.startsWith("/login") || value.startsWith("/api")) return fallback;
  return value;
}
