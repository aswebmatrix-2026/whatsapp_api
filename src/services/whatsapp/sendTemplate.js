import { badRequest } from "../../lib/errors.js";
import { graphRequest } from "./whatsappClient.js";
import { assertRecipient, callbackField, parseSendResponse } from "./sendText.js";

/** WhatsApp rejects newlines, tabs and 4+ spaces inside template parameters. */
export function cleanParam(value) {
  const text = String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim();
  if (!text) throw badRequest("A template parameter is empty. WhatsApp does not accept blank values");
  return text.slice(0, 1024);
}

const MEDIA_HEADERS = ["IMAGE", "VIDEO", "DOCUMENT"];

/**
 * Builds Meta's `components` array from the approved template and the resolved values.
 * @param {object} template  stored template ({ components, parameterFormat })
 * @param {{ header?: {name,value}[], body?: {name,value}[], buttons?: {index, params:{name,value}[]}[] }} values
 * @param {{ headerMedia?: { type: "image"|"video"|"document", id: string, filename?: string }, couponCode?: string }} extras
 */
export function buildTemplateComponents(template, values = {}, extras = {}) {
  const named = template.parameterFormat === "NAMED";
  const components = [];
  const textParam = (p) => ({ type: "text", text: cleanParam(p.value), ...(named ? { parameter_name: p.name } : {}) });

  const header = (template.components || []).find((c) => String(c.type).toUpperCase() === "HEADER");
  const headerFormat = header ? String(header.format || "TEXT").toUpperCase() : null;
  if (headerFormat && MEDIA_HEADERS.includes(headerFormat)) {
    const media = extras.headerMedia;
    if (!media?.id) throw badRequest(`This template has a ${headerFormat.toLowerCase()} header. Choose a media file for it`);
    if (media.type !== headerFormat.toLowerCase()) throw badRequest(`The template header needs a ${headerFormat.toLowerCase()}, not a ${media.type}`);
    components.push({ type: "header", parameters: [{ type: media.type, [media.type]: { id: media.id, ...(media.type === "document" && media.filename ? { filename: media.filename } : {}) } }] });
  } else if (headerFormat === "LOCATION") {
    throw badRequest("Templates with a location header are not supported yet");
  } else if (values.header?.length) {
    components.push({ type: "header", parameters: values.header.map(textParam) });
  }

  if (values.body?.length) components.push({ type: "body", parameters: values.body.map(textParam) });

  for (const button of values.buttons || []) {
    components.push({ type: "button", sub_type: "url", index: String(button.index), parameters: button.params.map((p) => ({ type: "text", text: cleanParam(p.value) })) });
  }
  const buttons = (template.components || []).find((c) => String(c.type).toUpperCase() === "BUTTONS")?.buttons || [];
  buttons.forEach((button, index) => {
    if (String(button.type).toUpperCase() === "COPY_CODE") {
      if (!extras.couponCode) throw badRequest("This template has a copy-code button. Provide the code");
      components.push({ type: "button", sub_type: "copy_code", index: String(index), parameters: [{ type: "coupon_code", coupon_code: String(extras.couponCode).slice(0, 15) }] });
    }
  });
  return components;
}

/** Sends an APPROVED template. Required for any business-initiated message outside the 24-hour window. */
export async function sendTemplate({ credentials, to, templateName, language, components = [], callbackData }) {
  assertRecipient(to);
  if (!/^[a-z0-9_]{1,512}$/.test(templateName || "")) throw badRequest("Invalid template name");
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language || "")) throw badRequest("Invalid template language");
  const data = await graphRequest({ credentials, method: "POST", path: `${credentials.phoneNumberId}/messages`, json: { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template", template: { name: templateName, language: { code: language }, ...(components.length ? { components } : {}) }, ...callbackField(callbackData) } });
  return parseSendResponse(data);
}
