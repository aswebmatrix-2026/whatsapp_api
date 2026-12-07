import { badRequest } from "../../lib/errors.js";
import { graphRequest } from "./whatsappClient.js";

const MB = 1024 * 1024;
/** WhatsApp Cloud API media rules: https://developers.facebook.com/docs/whatsapp/cloud-api/reference/media */
const RULES = {
  "image/jpeg": ["image", 5 * MB], "image/png": ["image", 5 * MB],
  "image/webp": ["sticker", 100 * 1024],
  "video/mp4": ["video", 16 * MB], "video/3gpp": ["video", 16 * MB],
  "audio/aac": ["audio", 16 * MB], "audio/mp4": ["audio", 16 * MB], "audio/mpeg": ["audio", 16 * MB], "audio/amr": ["audio", 16 * MB], "audio/ogg": ["audio", 16 * MB],
  "application/pdf": ["document", 100 * MB], "application/msword": ["document", 100 * MB], "application/vnd.ms-excel": ["document", 100 * MB], "application/vnd.ms-powerpoint": ["document", 100 * MB],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["document", 100 * MB],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["document", 100 * MB],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["document", 100 * MB],
  "text/plain": ["document", 100 * MB],
};

/** @returns {{ type: "image"|"video"|"audio"|"document"|"sticker", maxBytes: number }} */
export function validateForWhatsApp({ mimeType, bytes }) {
  const rule = RULES[String(mimeType).toLowerCase()];
  if (!rule) throw badRequest(`WhatsApp does not support ${mimeType || "this file type"}`);
  const [type, maxBytes] = rule;
  if (bytes > maxBytes) throw badRequest(`WhatsApp allows ${type}s up to ${maxBytes >= MB ? `${Math.round(maxBytes / MB)} MB` : `${Math.round(maxBytes / 1024)} KB`}. This file is ${(bytes / MB).toFixed(1)} MB`);
  if (bytes <= 0) throw badRequest("The file is empty");
  return { type, maxBytes };
}

/** Uploads a file to WhatsApp and returns the media id. Media ids expire after about 30 days. */
export async function uploadMedia({ credentials, buffer, mimeType, filename }) {
  const checked = validateForWhatsApp({ mimeType, bytes: buffer.length });
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mimeType);
  form.append("file", new Blob([buffer], { type: mimeType }), String(filename || "file").replace(/[\r\n"]/g, "_"));
  const data = await graphRequest({ credentials, method: "POST", path: `${credentials.phoneNumberId}/media`, form, timeoutMs: 120_000 });
  if (!data?.id) throw badRequest("WhatsApp did not return a media id");
  return { id: data.id, whatsappType: checked.type };
}
