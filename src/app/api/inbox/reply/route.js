import { adminRoute, auditContext, json, jsonError, readJson } from "@/lib/auth/guard";
import { actionKeys, lockedForSeconds, recordFailure } from "@/lib/auth/rateLimit";
import { objectId } from "@/lib/validation";
import { sendTextToContact } from "@/services/whatsapp/sendService";

/**
 * Admin reply to an incoming message. The same rules as every other send apply: the contact must be eligible
 * and must have messaged within 24 hours. Otherwise the request is refused (409). Limited to 60 replies per 15 minutes.
 * body: { contactId, text }
 */
export const POST = adminRoute(async (request, { admin }) => {
  const keys = actionKeys("inbox-reply", admin._id, 60);
  const wait = await lockedForSeconds(keys);
  if (wait > 0) return jsonError(429, `Too many replies. Try again in ${Math.ceil(wait / 60)} minute(s).`, { retryAfter: wait });
  await recordFailure(keys);

  const body = await readJson(request, 8192);
  const contactId = objectId(body.contactId, "contactId");
  const text = typeof body.text === "string" ? body.text : "";
  return json(await sendTextToContact({ contactId, text }, { ...auditContext(request, admin), purpose: "Inbox reply" }));
});
