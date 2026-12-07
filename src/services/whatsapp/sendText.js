import { badRequest } from "../../lib/errors.js";
import { graphRequest } from "./whatsappClient.js";

export const MAX_TEXT_LENGTH = 4096;

export function assertRecipient(to) {
  if (!/^[1-9]\d{7,14}$/.test(String(to))) throw badRequest("Recipient must be a phone number with country code, digits only");
}

/** biz_opaque_callback_data is echoed back in this message's status webhooks, so a status can be matched even if the API response was lost. Max 512 characters. */
export const callbackField = (value) => (value ? { biz_opaque_callback_data: String(value).slice(0, 512) } : {});

export const parseSendResponse = (data) => ({ messageId: data?.messages?.[0]?.id, waId: data?.contacts?.[0]?.wa_id, messageStatus: data?.messages?.[0]?.message_status });

/**
 * Free-form text. WhatsApp only allows this inside the 24-hour customer service window
 * (the person messaged you in the last 24 hours). Outside it, use sendTemplate.
 * A successful response means "accepted by WhatsApp", NOT "delivered".
 */
export async function sendText({ credentials, to, body, previewUrl = false, callbackData }) {
  assertRecipient(to);
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) throw badRequest("Message text is required");
  if (text.length > MAX_TEXT_LENGTH) throw badRequest(`Message is too long (max ${MAX_TEXT_LENGTH} characters)`);
  const data = await graphRequest({ credentials, method: "POST", path: `${credentials.phoneNumberId}/messages`, json: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text, preview_url: Boolean(previewUrl) }, ...callbackField(callbackData) } });
  return parseSendResponse(data);
}
