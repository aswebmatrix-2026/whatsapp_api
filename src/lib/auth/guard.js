import { NextResponse } from "next/server";
import { AppError, normalizeDbError } from "../errors.js";
import { getCookieName } from "./token.js";
import { resolveSession } from "./session.js";

export const json = (data, status = 200, headers = {}) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });
export const jsonError = (status, message, extra = {}) => json({ error: message, ...extra }, status);

/**
 * CSRF defence for cookie-authenticated requests that change data:
 *  1. A browser Origin / Sec-Fetch-Site from another site is rejected.
 *  2. Bodies must be application/json (a cross-site HTML form cannot send that without CORS approval).
 */
export function checkCsrf(request, { allowMultipart = false } = {}) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") && process.env.TRUST_PROXY === "true" ? request.headers.get("x-forwarded-host") : request.headers.get("host");
  if (origin) {
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch {
      return jsonError(403, "Invalid origin");
    }
    if (originHost !== host) return jsonError(403, "Cross-site request blocked");
  } else {
    const site = request.headers.get("sec-fetch-site");
    if (site && !["same-origin", "none"].includes(site)) return jsonError(403, "Cross-site request blocked");
  }
  const type = request.headers.get("content-type") || "";
  const hasBody = Number(request.headers.get("content-length") || 0) > 0;
  const allowed = type.toLowerCase().startsWith("application/json") || (allowMultipart && type.toLowerCase().startsWith("multipart/form-data"));
  if (hasBody && !allowed) return jsonError(415, allowMultipart ? "Content-Type must be application/json or multipart/form-data" : "Content-Type must be application/json");
  return null;
}

/** Who did it, for the audit log. */
export const auditContext = (request, admin) => ({ actorId: admin._id, ip: request.headers.get("x-real-ip") || undefined });

/** Reads a small JSON body safely (default max 64 KB). */
export async function readJson(request, maxBytes = 65536) {
  const text = await request.text();
  if (text.length > maxBytes) throw new AppError("Request body too large", { status: 413, code: "PAYLOAD_TOO_LARGE" });
  if (!text) return {};
  try {
    const data = JSON.parse(text);
    if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new AppError("Request body must be a JSON object", { status: 400, code: "INVALID_JSON" });
  }
}

export function handleError(error) {
  const normalized = normalizeDbError(error);
  if (normalized instanceof AppError) return jsonError(normalized.status, normalized.message, { code: normalized.code, ...(normalized.details ? { details: normalized.details } : {}) });
  console.error("[api] unexpected error:", error);
  return jsonError(500, "Something went wrong. Please try again.");
}

/** Authenticates from the request cookie. Returns null when not signed in. */
export async function authenticate(request) {
  const result = await resolveSession(request.cookies.get(getCookieName())?.value);
  return result.ok ? result : null;
}

/**
 * Wraps an API handler: only signed-in, active admins get through; others receive 401.
 * Mutating methods also pass the CSRF check.
 */
export function adminRoute(handler, { multipart = false } = {}) {
  return async (request, context) => {
    try {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
        const blocked = checkCsrf(request, { allowMultipart: multipart });
        if (blocked) return blocked;
      }
      const auth = await authenticate(request);
      if (!auth) return jsonError(401, "Authentication required", { code: "UNAUTHENTICATED" });
      return await handler(request, { ...context, admin: auth.admin, session: auth.session });
    } catch (error) {
      return handleError(error);
    }
  };
}
