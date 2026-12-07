import { checkCsrf, handleError, json } from "@/lib/auth/guard";
import { destroySession } from "@/lib/auth/session";
import { expiredCookieOptions, getCookieName, verifySessionToken } from "@/lib/auth/token";
import { logActivity } from "@/services/activityService";

/** Always succeeds from the user's point of view: the cookie is cleared and the server session deleted. */
export async function POST(request) {
  try {
    const blocked = checkCsrf(request);
    if (blocked) return blocked;

    const verified = await verifySessionToken(request.cookies.get(getCookieName())?.value);
    if (verified.ok) {
      await destroySession(verified.sid);
      await logActivity({ actorId: verified.aid, action: "auth.logout", description: "Signed out", tone: "info" });
    }
    const response = json({ ok: true });
    response.cookies.set(getCookieName(), "", expiredCookieOptions());
    return response;
  } catch (error) {
    return handleError(error);
  }
}
