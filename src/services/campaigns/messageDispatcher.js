import { connectDB } from "../../lib/db/connect.js";
import { AppError } from "../../lib/errors.js";
import { renderMessage, resolveTemplateValues } from "../../lib/personalization.js";
import { whatsappCompat } from "../../lib/media/fileTypes.js";
import { Media, MessageLog, MessageTemplate } from "../../models/index.js";
import { isSuppressed } from "../eligibility.js";
import { listCustomFieldKeys } from "../personalizationService.js";
import { validateTemplateUsage } from "../templateValidationService.js";
import { loadCredentials } from "../whatsapp/credentials.js";
import { WhatsAppApiError } from "../whatsapp/errors.js";
import { ensureWhatsAppMediaId } from "../whatsapp/sendService.js";
import { sendMedia } from "../whatsapp/sendMedia.js";
import { sendText } from "../whatsapp/sendText.js";
import { buildTemplateComponents, sendTemplate } from "../whatsapp/sendTemplate.js";
import { callbackDataFor } from "../recipientService.js";
import { classifyContact } from "./recipientSelection.js";

/** A problem with the campaign itself (template no longer approved, media missing). Pauses the campaign; nobody was messaged. */
export class CampaignSetupError extends AppError {
  constructor(message) {
    super(message, { status: 409, code: "CAMPAIGN_SETUP" });
    this.name = "CampaignSetupError";
  }
}

const MEDIA_REFRESH_MS = 10 * 60_000;

/**
 * Everything that is the same for every recipient of one campaign, loaded ONCE per run: credentials, the approved template,
 * the media (uploaded to WhatsApp once, reused by id). Throws CampaignSetupError if the campaign can no longer be sent.
 */
export async function buildRunContext(campaign) {
  await connectDB();
  const credentials = await loadCredentials();
  const ctx = {
    campaignId: String(campaign._id),
    messageType: campaign.messageType,
    messageContent: campaign.messageContent || "",
    mapping: campaign.templateConfig?.mapping || {},
    couponCode: campaign.templateConfig?.couponCode,
    credentials,
    template: null,
    headerMedia: null,
    media: null,
    customKeys: [],
    mediaCheckedAt: Date.now(),
    _sources: {},
  };

  if (campaign.messageType === "template") {
    // Meta can pause or disable a template at any time, so it is checked again right before sending.
    const check = await validateTemplateUsage({ templateId: String(campaign.templateId), mapping: ctx.mapping, headerMediaId: campaign.templateConfig?.headerMediaId ? String(campaign.templateConfig.headerMediaId) : undefined, couponCode: ctx.couponCode, language: campaign.language || undefined });
    if (!check.valid) throw new CampaignSetupError(`The template can no longer be used: ${check.problems.join(". ")}`);
    ctx.template = await MessageTemplate.findById(campaign.templateId).lean();
    const header = ctx.template.components.find((c) => String(c.type).toUpperCase() === "HEADER");
    const format = header ? String(header.format || "TEXT").toUpperCase() : "TEXT";
    if (["IMAGE", "VIDEO", "DOCUMENT"].includes(format)) {
      const media = await Media.findOne({ _id: campaign.templateConfig?.headerMediaId, status: "active" }).lean();
      if (!media) throw new CampaignSetupError("The header media no longer exists");
      ctx._sources.header = { media, type: format.toLowerCase() };
    }
  } else if (campaign.messageType === "text") {
    ctx.customKeys = (await listCustomFieldKeys()).map((k) => k.key);
  } else {
    const media = await Media.findOne({ _id: campaign.mediaId, status: "active" }).lean();
    if (!media) throw new CampaignSetupError("The media file no longer exists");
    const as = whatsappCompat(media.mimeType).sendableAs;
    if (as !== campaign.messageType) throw new CampaignSetupError(`The file cannot be sent as a WhatsApp ${campaign.messageType}`);
    ctx._sources.media = { media, type: as };
    ctx.customKeys = (await listCustomFieldKeys()).map((k) => k.key);
  }
  await refreshMedia(ctx, { force: true });
  return ctx;
}

/** WhatsApp media ids expire (about 30 days); this re-checks the cached id every few minutes and uploads again only when needed. */
export async function refreshMedia(ctx, { force = false } = {}) {
  if (!force && Date.now() - ctx.mediaCheckedAt < MEDIA_REFRESH_MS) return;
  try {
    if (ctx._sources.header) {
      const { media, type } = ctx._sources.header;
      ctx.headerMedia = { type, id: await ensureWhatsAppMediaId(media, ctx.credentials), filename: media.displayName || media.originalName };
    }
    if (ctx._sources.media) {
      const { media, type } = ctx._sources.media;
      ctx.media = { type, id: await ensureWhatsAppMediaId(media, ctx.credentials), filename: media.displayName || media.originalName };
    }
  } catch (error) {
    throw new CampaignSetupError(`The media file could not be prepared for WhatsApp: ${error.message}`);
  }
  ctx.mediaCheckedAt = Date.now();
}

/**
 * Per recipient, BEFORE anything is sent: is this person still eligible, and can the message be personalised?
 * Returns { ok: true, message } or { ok: false, reason } (an exclusion reason, see lib/campaigns/constants.js).
 * Consent is checked again here because someone may have replied STOP after the campaign was confirmed.
 */
export async function prepareMessage(ctx, contact) {
  if (!contact) return { ok: false, reason: "not_found" };
  const reason = classifyContact(contact, { messageType: ctx.messageType, messageContent: ctx.messageContent, mapping: ctx.mapping, template: ctx.template, customKeys: ctx.customKeys }, { suppressed: await isSuppressed(contact.phoneNumber) });
  if (reason) return { ok: false, reason };
  try {
    if (ctx.messageType === "template") {
      const { values } = resolveTemplateValues(ctx.template.components, ctx.mapping, contact);
      const components = buildTemplateComponents(ctx.template, values, { headerMedia: ctx.headerMedia ?? undefined, couponCode: ctx.couponCode });
      return { ok: true, message: { kind: "template", components } };
    }
    if (ctx.messageType === "text") return { ok: true, message: { kind: "text", body: renderMessage(ctx.messageContent, contact, { customFieldKeys: ctx.customKeys }).text } };
    const caption = ctx.messageContent ? renderMessage(ctx.messageContent, contact, { customFieldKeys: ctx.customKeys }).text : undefined;
    return { ok: true, message: { kind: "media", caption } };
  } catch (error) {
    // An empty template parameter and the like: this contact's data cannot fill the template.
    if (error instanceof AppError) return { ok: false, reason: "missing_data" };
    throw error;
  }
}

/**
 * The single place that talks to Meta for a campaign message. One request, NO automatic retry inside (the HTTP client does not
 * retry POSTs). The recipient id travels as callback data so a status webhook can find the recipient even if our database
 * never learns the message id. Returns { messageId, waId }; throws WhatsAppApiError otherwise.
 */
export async function submitMessage(ctx, recipient, message) {
  const callbackData = callbackDataFor(recipient._id);
  const to = recipient.phoneNumber;
  let result;
  if (message.kind === "template") {
    result = await sendTemplate({ credentials: ctx.credentials, to, templateName: ctx.template.metaTemplateName, language: ctx.template.language, components: message.components, callbackData });
  } else if (message.kind === "text") {
    result = await sendText({ credentials: ctx.credentials, to, body: message.body, callbackData });
  } else {
    result = await sendMedia({ credentials: ctx.credentials, to, type: ctx.media.type, mediaId: ctx.media.id, caption: message.caption, filename: ctx.media.filename, callbackData });
  }
  // HTTP success without a message id: we cannot say whether it was accepted, so it is ambiguous, not a success.
  if (!result?.messageId) throw new WhatsAppApiError({ category: "unknown", message: "WhatsApp answered successfully but returned no message id. The outcome is unknown.", ambiguous: true });
  return { messageId: result.messageId, waId: result.waId };
}

/** One log row per accepted message. Never throws: the recipient row is the source of truth. */
export async function recordSubmission(ctx, recipient, { messageId, at = new Date() }) {
  try {
    await MessageLog.updateOne(
      { messageId },
      { $setOnInsert: { campaignId: recipient.campaignId, contactId: recipient.contactId, phoneNumber: recipient.phoneNumber, direction: "outbound", messageType: ctx.messageType, status: "submitted", timestamp: at } },
      { upsert: true },
    );
  } catch (error) {
    if (error?.code !== 11000) console.error("[campaign] could not write message log:", error.message);
  }
}

