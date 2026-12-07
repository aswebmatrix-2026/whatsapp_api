import { NextResponse } from "next/server";
import { getCookieName, verifySessionToken } from "./lib/auth/token.js";

/**
 * First line of defence, runs before every request. It only checks the token signature and expiry
 * (fast, no database). The REAL check, which also confirms the session still exists, happens in
 * the dashboard layout and in every API route (see lib/auth/guard.js and lib/auth/dal.js).
 */
// The WhatsApp webhook is called by Meta, which has no session. It is protected by the verify token (GET)
// and by the X-Hub-Signature-256 signature (POST) inside the route.
const PUBLIC_API = ["/api/auth/login", "/api/auth/logout", "/api/webhooks/whatsapp"];

export async function proxy(request) {
  const { pathname, search } = request.nextUrl;
  const token = request.cookies.get(getCookieName())?.value;
  const result = await verifySessionToken(token);

  if (pathname.startsWith("/api/")) {
    if (PUBLIC_API.includes(pathname) || result.ok) return NextResponse.next();
    return NextResponse.json({ error: "Authentication required", code: result.reason === "expired" ? "SESSION_EXPIRED" : "UNAUTHENTICATED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  // The login page decides for itself (it checks the database), so a stale cookie can never cause a redirect loop.
  if (pathname === "/login") return NextResponse.next();

  if (result.ok) return NextResponse.next();

  const url = new URL("/login", request.url);
  if (pathname !== "/" && pathname !== "/dashboard") url.searchParams.set("next", pathname + search);
  if (result.reason === "expired") url.searchParams.set("reason", "expired");
  const response = NextResponse.redirect(url);
  if (token) response.cookies.delete(getCookieName());
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|icons/|images/|favicon.ico).*)"],
};
