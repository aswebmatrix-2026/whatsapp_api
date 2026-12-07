import { adminRoute, auditContext, json, jsonError, readJson } from "@/lib/auth/guard";
import { actionKeys, lockedForSeconds, recordFailure } from "@/lib/auth/rateLimit";
import { oneOf, objectId } from "@/lib/validation";
import { sendMediaToContact, sendTemplateToContact, sendTextToContact } from "@/services/whatsapp/sendService";

/**
 * Admin-only test send to ONE existing contact who has opted in. Limited to 10 attempts per 15 minutes.
 * body: { contactId, mode: "text" | "template" | "media", text?, templateId?, mapping?, headerMediaId?, couponCode?, mediaId?, caption? }
 * The reply says "accepted", never "delivered". Delivery status arrives through the webhook.
 */
export const POST = adminRoute(async (request, { admin }) => {
  const keys = actionKeys("test-send", admin._id, 10);
  const wait = await lockedForSeconds(keys);
  if (wait > 0) return jsonError(429, `Too many test messages. Try again in ${Math.ceil(wait / 60)} minute(s).`, { retryAfter: wait });
  await recordFailure(keys); // counts every attempt

  const body = await readJson(request);
  const contactId = objectId(body.contactId, "contactId");
  const mode = oneOf(body.mode, ["text", "template", "media"], "mode");
  const ctx = { ...auditContext(request, admin), purpose: "Test message" };

  if (mode === "text") return json(await sendTextToContact({ contactId, text: body.text }, ctx));
  if (mode === "template") return json(await sendTemplateToContact({ contactId, templateId: objectId(body.templateId, "templateId"), mapping: body.mapping || {}, headerMediaId: body.headerMediaId, couponCode: body.couponCode }, ctx));
  return json(await sendMediaToContact({ contactId, mediaId: objectId(body.mediaId, "mediaId"), caption: body.caption }, ctx));
});
