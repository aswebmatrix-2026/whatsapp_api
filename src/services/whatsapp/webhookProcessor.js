import { connectDB } from "../../lib/db/connect.js";
import { CampaignRecipient, Contact, MessageLog, MessageTemplate } from "../../models/index.js";
import { refreshCounters } from "../campaignService.js";
import { markRecipientStatus, reconcileFromCallback, stashPendingStatus } from "../recipientService.js";
import { createLog, updateStatusByMessageId } from "../messageLogService.js";
import { unsubscribe } from "../unsubscribeService.js";
import { logActivity } from "../activityService.js";
import { mapGraphError } from "./errors.js";
import { mapTemplateStatus } from "./templates.js";

const STATUSES = ["sent", "delivered", "read", "failed"];
const MESSAGE_ID = /^[A-Za-z0-9._=+/\-]{3,200}$/;
// Only an exact one-word reply opts a person out ("please stop" does not), to avoid accidental opt-outs.
const STOP_WORDS = /^\s*(stop|stop all|unsubscribe|opt[\s-]?out|optout)\s*[.!]?\s*$/i;

const MESSAGE_TYPES = { text: "text", image: "image", video: "video", document: "document", audio: "audio", interactive: "interactive", button: "interactive" };

/** Copy of the payload that is safe to keep: message text and profile names are removed. */
export function redactPayload(payload) {
  const copy = JSON.parse(JSON.stringify(payload ?? {}));
  for (const entry of copy.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      for (const contact of value.contacts || []) if (contact.profile) contact.profile.name = "[redacted]";
      for (const m of value.messages || []) {
        if (m.text) m.text.body = "[redacted]";
        if (m.button) m.button.text = "[redacted]";
        if (m.interactive) m.interactive = { type: m.interactive.type };
        for (const kind of ["image", "video", "document", "audio"]) if (m[kind]?.caption) m[kind].caption = "[redacted]";
      }
    }
  }
  return copy;
}

const toDate = (seconds) => {
  const ms = Number(seconds) * 1000;
  return Number.isFinite(ms) && ms > 0 && ms < Date.now() + 86_400_000 ? new Date(ms) : new Date();
};

async function handleStatuses(statuses = [], summary, campaigns) {
  for (const st of statuses) {
    const status = String(st.status || "").toLowerCase();
    if (!STATUSES.includes(status) || !MESSAGE_ID.test(String(st.id))) {
      summary.ignored += 1;
      continue;
    }
    const at = toDate(st.timestamp);
    let errorCode;
    let errorMessage;
    if (status === "failed") {
      const err = st.errors?.[0] || {};
      const mapped = mapGraphError(200, err);
      errorCode = err.code !== undefined ? String(err.code).slice(0, 50) : "unknown";
      errorMessage = mapped.category === "unknown" ? String(err.title || "Delivery failed").replace(/[\u0000-\u001f]/g, " ").slice(0, 200) : mapped.message;
    }
    const log = await updateStatusByMessageId(st.id, status, errorCode, errorMessage);
    let recipient = await markRecipientStatus({ messageId: st.id, status, errorCode, errorMessage, at });
    if (!recipient) {
      // Not stored on any recipient yet: match through the callback data we attached when sending (also repairs "unconfirmed" rows).
      recipient = await reconcileFromCallback({ callbackData: st.biz_opaque_callback_data, messageId: st.id, status, errorCode, errorMessage, at });
    }
    if (recipient?.campaignId) campaigns.add(String(recipient.campaignId));
    if (log || recipient) {
      summary.statusUpdates += 1;
      continue;
    }
    summary.ignored += 1; // out-of-order update that would move the status backwards, or a message id we do not know
    // If we have never stored this id, the webhook was faster than our own database write of the API response: keep it for a moment.
    const known = (await CampaignRecipient.exists({ messageId: st.id })) || (await MessageLog.exists({ messageId: st.id }));
    if (!known) await stashPendingStatus({ messageId: st.id, status, errorCode, errorMessage, at });
  }
}

const MEDIA_KINDS = ["image", "video", "document", "audio", "sticker"];
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
const digits = (value) => String(value ?? "").replace(/\D/g, "") || undefined;

/** Keeps a short, printable copy of a value from the payload. Anything that is not a string is dropped. */
function clean(value, max) {
  if (typeof value !== "string") return undefined;
  return value.replace(CONTROL_CHARS, "").trim().slice(0, max) || undefined;
}

/**
 * Reads the content, reply context and media details of one inbound message. Nothing else from the message is kept.
 * Text, captions, button and list replies, and reactions become `content`. Media files are not downloaded: only their ids and types are stored.
 */
export function extractInbound(m) {
  const kind = MEDIA_KINDS.find((k) => m[k]);
  let content = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.reaction?.emoji;
  if (kind && m[kind].caption) content = m[kind].caption;
  const info = { rawType: clean(m.type, 40), content: clean(typeof content === "string" ? content : "", 4096), contextMessageId: clean(m.context?.id, 200) };
  if (kind) {
    const media = { mediaId: clean(m[kind].id, 200), mimeType: clean(m[kind].mime_type, 100), filename: clean(m[kind].filename, 200) };
    if (media.mediaId || media.mimeType) info.media = media;
  }
  return info;
}

async function handleInbound(messages = [], summary) {
  for (const m of messages) {
    const from = String(m.from || "").replace(/\D/g, "");
    if (!/^[1-9]\d{7,14}$/.test(from) || !MESSAGE_ID.test(String(m.id))) {
      summary.ignored += 1;
      continue;
    }
    const at = toDate(m.timestamp);
    const info = extractInbound(m);
    const contact = await Contact.findOneAndUpdate({ phoneNumber: from }, { $max: { lastInboundAt: at } }, { returnDocument: "after" }).select("_id name").lean();
    try {
      await createLog({ phoneNumber: from, contactId: contact?._id ?? null, direction: "inbound", status: "received", messageType: MESSAGE_TYPES[m.type] ?? "other", messageId: m.id, timestamp: at, ...info });
      summary.inbound += 1;
    } catch (error) {
      if (error?.status !== 409) throw error; // duplicate webhook delivery: the message was already stored
      continue;
    }

    const text = info.content ?? "";
    if (STOP_WORDS.test(text)) {
      await unsubscribe({ phoneNumber: from, international: true, source: "whatsapp_reply", reason: "Replied STOP" });
      await logActivity({ action: "consent.opt_out", entityType: contact ? "contact" : undefined, entityId: contact?._id, description: "Opted out by replying STOP on WhatsApp", tone: "warning" });
      summary.optOuts += 1;
    }
  }
}

async function handleTemplateStatus(value, summary) {
  const status = mapTemplateStatus(value.event);
  const filter = value.message_template_id ? { metaTemplateId: String(value.message_template_id) } : { metaTemplateName: value.message_template_name, language: value.message_template_language };
  const reason = value.reason && value.reason !== "NONE" ? String(value.reason).slice(0, 300) : undefined;
  const res = await MessageTemplate.updateOne(filter, { $set: { status, rejectedReason: status === "rejected" ? reason : undefined, lastSyncedAt: new Date() } });
  if (res.matchedCount) summary.templateUpdates += 1;
  else summary.ignored += 1;
}

/** Names of the webhook fields in this payload, e.g. "messages" or "messages,message_template_status_update". */
export function eventTypesOf(payload) {
  const fields = (payload?.entry || []).flatMap((entry) => (entry.changes || []).map((change) => clean(change.field, 60))).filter(Boolean);
  return [...new Set(fields)].join(",").slice(0, 80) || "unknown";
}

/**
 * One short entry per status, inbound message or template update, for the webhook event log.
 * Contains ids, numbers, statuses and times only: never message text, captions or profile names.
 */
export function summarizeItems(payload) {
  const items = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (change.field === "messages") {
        for (const st of value.statuses || []) {
          const code = st.errors?.[0]?.code;
          items.push({ kind: "status", messageId: clean(st.id, 200), phoneNumber: digits(st.recipient_id), status: clean(st.status, 20), at: toDate(st.timestamp), errorCode: code === undefined ? undefined : clean(String(code), 50) });
        }
        for (const m of value.messages || []) items.push({ kind: "message", messageId: clean(m.id, 200), phoneNumber: digits(m.from), status: "received", messageType: clean(m.type, 40), at: toDate(m.timestamp) });
      } else if (change.field === "message_template_status_update") {
        items.push({ kind: "template", status: clean(value.event, 30), templateName: clean(value.message_template_name, 120), at: new Date() });
      } else {
        items.push({ kind: "other", status: clean(change.field, 60), at: new Date() });
      }
    }
  }
  return items.slice(0, 50);
}

/** Applies one verified webhook payload to the database. Safe to run twice (updates only move forward). */
export async function processWebhookPayload(payload) {
  await connectDB();
  const summary = { statusUpdates: 0, inbound: 0, optOuts: 0, templateUpdates: 0, ignored: 0 };
  const campaigns = new Set();
  for (const entry of payload?.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (change.field === "messages") {
        await handleStatuses(value.statuses, summary, campaigns);
        await handleInbound(value.messages, summary);
      } else if (change.field === "message_template_status_update") {
        await handleTemplateStatus(value, summary);
      }
    }
  }
  for (const id of campaigns) await refreshCounters(id);
  return summary;
}
