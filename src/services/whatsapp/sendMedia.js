import { badRequest } from "../../lib/errors.js";
import { graphRequest } from "./whatsappClient.js";
import { assertRecipient, callbackField, parseSendResponse } from "./sendText.js";

export const MEDIA_TYPES = ["image", "video", "audio", "document", "sticker"];

/**
 * Sends a file that was already uploaded to WhatsApp (see uploadMedia). The media id is used, not a URL,
 * so WhatsApp never has to download from Cloudinary. Captions are not allowed on audio and stickers.
 */
export async function sendMedia({ credentials, to, type, mediaId, caption, filename, callbackData }) {
  assertRecipient(to);
  if (!MEDIA_TYPES.includes(type)) throw badRequest(`Media type must be one of: ${MEDIA_TYPES.join(", ")}`);
  if (!mediaId || typeof mediaId !== "string") throw badRequest("A WhatsApp media id is required");
  const media = { id: mediaId };
  if (caption) {
    if (["audio", "sticker"].includes(type)) throw badRequest(`${type[0].toUpperCase()}${type.slice(1)} messages cannot have a caption`);
    if (String(caption).length > 1024) throw badRequest("Caption is too long (max 1024 characters)");
    media.caption = String(caption);
  }
  if (type === "document" && filename) media.filename = String(filename).replace(/[\u0000-\u001f]/g, "").slice(0, 240);
  const data = await graphRequest({ credentials, method: "POST", path: `${credentials.phoneNumberId}/messages`, json: { messaging_product: "whatsapp", recipient_type: "individual", to, type, [type]: media, ...callbackField(callbackData) } });
  return parseSendResponse(data);
}
