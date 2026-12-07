import { AppError, badRequest, conflict, notFound } from "../../lib/errors.js";
import { resolveTemplateValues, validateTemplateMapping } from "../../lib/personalization.js";
import { whatsappCompat } from "../../lib/media/fileTypes.js";
import { connectDB } from "../../lib/db/connect.js";
import { Contact, Media, MessageLog, MessageTemplate } from "../../models/index.js";
import { logActivity } from "../activityService.js";
import { checkContactEligibility } from "../eligibility.js";
import { listCustomFieldKeys } from "../personalizationService.js";
import { loadCredentials } from "./credentials.js";
import { WhatsAppApiError } from "./errors.js";
import { sendText } from "./sendText.js";
import { buildTemplateComponents, sendTemplate } from "./sendTemplate.js";
import { sendMedia } from "./sendMedia.js";
import { uploadMedia, validateForWhatsApp } from "./uploadMedia.js";

/**
 * Sending to ONE contact with every safety rule applied. (Bulk campaign sending reuses these rules later.)
 *  - The contact must be explicitly opted in, active and not suppressed.
 *  - Free text and media need the 24-hour customer service window; otherwise only approved templates work.
 *  - The result is "accepted by the API". It is stored as `queued` and only becomes sent/delivered/read when
 *    WhatsApp reports it through the webhook.
 */
export const WINDOW_MS = 24 * 60 * 60 * 1000;
export const ACCEPTED_NOTE = "Accepted by the WhatsApp API. This is not a delivery confirmation: delivery and read status arrive later through the webhook.";

async function loadEligibleContact(contactId) {
  await connectDB();
  const contact = await Contact.findById(contactId).lean();
  if (!contact) throw notFound("Contact");
  const eligibility = await checkContactEligibility(contact);
  if (!eligibility.ok) throw new AppError(`Cannot message this contact: ${eligibility.reason}`, { status: 409, code: "NOT_ELIGIBLE" });
  return contact;
}

function assertWindow(contact) {
  const at = contact.lastInboundAt ? new Date(contact.lastInboundAt).getTime() : 0;
  if (!at || Date.now() - at > WINDOW_MS) {
    throw new AppError("This contact has not messaged you in the last 24 hours, so free-form messages are not allowed. Send an approved template instead.", { status: 409, code: "OUTSIDE_WINDOW" });
  }
}

async function record(contact, messageType, outcome) {
  try {
    await MessageLog.create({ contactId: contact._id, phoneNumber: contact.phoneNumber, direction: "outbound", messageType, timestamp: new Date(), ...outcome });
  } catch (error) {
    console.error("[whatsapp] could not write message log:", error.message);
  }
}

async function dispatch({ contactId, messageType, ctx = {}, prepare, send }) {
  const contact = await loadEligibleContact(contactId);
  const credentials = await loadCredentials();
  const prepared = prepare ? await prepare(contact, credentials) : undefined;
  try {
    const result = await send(credentials, contact, prepared);
    if (!result.messageId) throw new WhatsAppApiError({ category: "unknown", message: "WhatsApp accepted the request but returned no message id" });
    await record(contact, messageType, { status: "queued", messageId: result.messageId });
    await logActivity({ actorId: ctx.actorId, action: "whatsapp.message_accepted", entityType: "contact", entityId: contact._id, description: `${ctx.purpose || "Message"} (${messageType}) accepted by WhatsApp API; awaiting delivery status`, tone: "info", ipAddress: ctx.ip });
    return { accepted: true, messageId: result.messageId, status: "queued", note: ACCEPTED_NOTE };
  } catch (error) {
    if (error instanceof WhatsAppApiError) {
      await record(contact, messageType, { status: "failed", ...error.safe });
      await logActivity({ actorId: ctx.actorId, action: "whatsapp.message_failed", entityType: "contact", entityId: contact._id, description: `${ctx.purpose || "Message"} (${messageType}) failed: ${error.message}`.slice(0, 290), tone: "danger", ipAddress: ctx.ip });
    }
    throw error;
  }
}

export function sendTextToContact({ contactId, text }, ctx) {
  return dispatch({ contactId, messageType: "text", ctx, prepare: (contact) => assertWindow(contact), send: (credentials, contact) => sendText({ credentials, to: contact.phoneNumber, body: text }) });
}

export function sendTemplateToContact({ contactId, templateId, mapping = {}, headerMediaId, couponCode }, ctx, deps) {
  return dispatch({
    contactId,
    messageType: "template",
    ctx,
    async prepare(contact, credentials) {
      const template = await MessageTemplate.findById(templateId).lean();
      if (!template) throw notFound("Template");
      if (template.status !== "approved") throw conflict(`This template is ${template.status}. Only approved templates can be sent`);
      const customKeys = (await listCustomFieldKeys()).map((k) => k.key);
      const check = validateTemplateMapping(template.components, mapping, { customFieldKeys: customKeys });
      if (!check.valid) throw badRequest(check.errors.join(". "), { problems: check.errors });
      const { values, missing } = resolveTemplateValues(template.components, mapping, contact);
      if (missing.length) throw badRequest(`${contact.name} has no value for: ${missing.join(", ")}. Add the data to the contact or map a fixed value`, { missing });

      const header = template.components.find((c) => String(c.type).toUpperCase() === "HEADER");
      const format = header ? String(header.format || "TEXT").toUpperCase() : "TEXT";
      let headerMedia;
      if (["IMAGE", "VIDEO", "DOCUMENT"].includes(format)) {
        if (!headerMediaId) throw badRequest(`This template has a ${format.toLowerCase()} header. Choose a media file for it`);
        const media = await Media.findOne({ _id: headerMediaId, status: "active" }).lean();
        if (!media) throw notFound("Media");
        const id = await ensureWhatsAppMediaId(media, credentials, deps);
        headerMedia = { type: format.toLowerCase(), id, filename: media.displayName || media.originalName };
      }
      return { template, components: buildTemplateComponents(template, values, { headerMedia, couponCode }) };
    },
    send: (credentials, contact, prepared) => sendTemplate({ credentials, to: contact.phoneNumber, templateName: prepared.template.metaTemplateName, language: prepared.template.language, components: prepared.components }),
  });
}

export function sendMediaToContact({ contactId, mediaId, caption }, ctx, deps) {
  return dispatch({
    contactId,
    messageType: "media",
    ctx,
    async prepare(contact, credentials) {
      assertWindow(contact);
      const media = await Media.findOne({ _id: mediaId, status: "active" }).lean();
      if (!media) throw notFound("Media");
      const as = whatsappCompat(media.mimeType).sendableAs;
      if (!as || as === "sticker") throw badRequest(whatsappCompat(media.mimeType).note || "This file cannot be sent as a WhatsApp message");
      return { media, type: as, id: await ensureWhatsAppMediaId(media, credentials, deps) };
    },
    send: (credentials, contact, p) => sendMedia({ credentials, to: contact.phoneNumber, type: p.type, mediaId: p.id, caption, filename: p.media.displayName || p.media.originalName }),
  }).then((r) => r);
}

// ---------------------------------------------------------------------------
// Media: Cloudinary -> WhatsApp media id
// ---------------------------------------------------------------------------
const allowedHosts = () => ["res.cloudinary.com", ...String(process.env.MEDIA_ALLOWED_HOSTS || "").split(",").map((h) => h.trim()).filter(Boolean)];

/** Downloads a library file. Only https Cloudinary hosts are allowed (SSRF protection) and the size is capped. */
export async function defaultFetchBuffer(url, maxBytes) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw badRequest("Media URL is invalid");
  }
  if (parsed.protocol !== "https:" || !allowedHosts().includes(parsed.hostname)) throw badRequest("Media can only be fetched from Cloudinary over https");
  const response = await fetch(parsed, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new AppError("Could not download the file from Cloudinary", { status: 502, code: "MEDIA_DOWNLOAD_FAILED" });
  if (Number(response.headers.get("content-length")) > maxBytes) throw badRequest("The file is larger than WhatsApp allows");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw badRequest("The file is larger than WhatsApp allows");
  return buffer;
}

/**
 * A Cloudinary URL is NOT something WhatsApp accepts by itself. The file is uploaded to WhatsApp once and the
 * returned media id is used for sending. Ids expire after about 30 days, so a cached id is reused for 29.
 */
export async function ensureWhatsAppMediaId(media, credentials, { fetchBuffer = defaultFetchBuffer } = {}) {
  const cached = media.whatsapp;
  if (cached?.mediaId && cached.expiresAt && new Date(cached.expiresAt).getTime() > Date.now() + 60 * 60 * 1000) return cached.mediaId;

  const rule = validateForWhatsApp({ mimeType: media.mimeType, bytes: media.bytes });
  const buffer = await fetchBuffer(media.secureUrl, rule.maxBytes);
  const { id } = await uploadMedia({ credentials, buffer, mimeType: media.mimeType, filename: media.originalName });
  await Media.updateOne({ _id: media._id }, { $set: { "whatsapp.mediaId": id, "whatsapp.uploadedAt": new Date(), "whatsapp.expiresAt": new Date(Date.now() + 29 * 86_400_000) } });
  return id;
}
