import { AppError } from "../../lib/errors.js";

/**
 * Turns a Meta Graph API error into something safe and useful. Meta error codes:
 * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
const BY_CODE = [
  [[190, 102, 104], "auth", "The access token is invalid or has expired. Create a new token in Meta Business Settings and save it in WhatsApp Settings.", false],
  [[10, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 219, 220, 221, 222, 223, 224, 225, 226, 227, 228, 229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269, 270, 271, 272, 273, 274, 275, 276, 277, 278, 279, 280, 281, 282, 283, 284, 285, 286, 287, 288, 289, 290, 291, 292, 293, 294, 295, 296, 297, 298, 299], "permission", "The token is missing a permission. It needs whatsapp_business_messaging and whatsapp_business_management.", false],
  [[4, 17, 32, 613, 80007, 130429, 131048, 131056], "rate_limit", "WhatsApp rate limit reached. Wait a moment and try again.", true],
  [[131047], "window", "More than 24 hours have passed since this person last messaged you. Send an approved template message instead.", false],
  [[131026], "recipient", "WhatsApp could not deliver to this number. It may not be on WhatsApp.", false],
  [[131030], "recipient", "This number is not in the allowed recipient list. While your app is in development, add it under API Setup in the Meta dashboard.", false],
  [[131021], "recipient", "The recipient number is the same as your own WhatsApp number.", false],
  [[131049, 130472], "recipient", "WhatsApp chose not to deliver this marketing message to this person (ecosystem engagement limit).", false],
  [[131042], "billing", "There is a payment problem on the WhatsApp Business Account. Check billing in Meta Business Settings.", false],
  [[131031], "account", "The WhatsApp Business Account is locked or restricted by Meta.", false],
  [[131051], "media", "WhatsApp does not support this message type.", false],
  [[131052, 131053], "media", "WhatsApp could not use this media file (download, upload or unsupported format).", false],
  [[131008, 131009, 100], "parameter", "Meta rejected a parameter in the request.", false],
  [[132000, 132012], "template", "The template parameters do not match the approved template (count or format).", false],
  [[132001], "template", "This template does not exist in the selected language. Sync templates and check the name and language.", false],
  [[132005], "template", "The translated template text is too long.", false],
  [[132007], "template", "The template content violates WhatsApp policy.", false],
  [[132015, 132016], "template", "This template is paused or disabled by Meta because of low quality. Use another template.", false],
  [[133004, 133005, 133006, 133010, 133015], "account", "The WhatsApp phone number is not registered or not ready. Check it in the Meta dashboard.", false],
  [[368], "account", "The WhatsApp account is temporarily blocked for policy violations.", false],
  [[131057], "server", "WhatsApp is briefly unavailable for this number (maintenance or a throughput upgrade). Try again in a minute.", true],
  [[1, 2, 131000, 133000, 135000], "server", "WhatsApp had a temporary problem. Try again shortly.", true],
];

export function mapGraphError(httpStatus, error = {}) {
  const code = Number(error.code);
  const subcode = Number(error.error_subcode) || undefined;
  const base = { code: Number.isFinite(code) ? code : undefined, subcode, fbtraceId: error.fbtrace_id, httpStatus };

  if (code === 100 && subcode === 33) {
    return { ...base, category: "parameter", message: "The Phone Number ID or Business Account ID is wrong, or this token cannot access it.", retryable: false };
  }
  const hit = BY_CODE.find(([codes]) => codes.includes(code));
  if (hit) return { ...base, category: hit[1], message: hit[2], retryable: hit[3] };
  if (httpStatus === 429) return { ...base, category: "rate_limit", message: "WhatsApp rate limit reached. Wait a moment and try again.", retryable: true };
  if (httpStatus === 401) return { ...base, category: "auth", message: "WhatsApp rejected the access token.", retryable: false };
  if (httpStatus >= 500) return { ...base, category: "server", message: "WhatsApp had a temporary problem. Try again shortly.", retryable: true };
  return { ...base, category: "unknown", message: "WhatsApp could not complete the request.", retryable: false };
}

const STATUS_BY_CATEGORY = { auth: 502, permission: 502, rate_limit: 429, server: 503, network: 503, account: 502, billing: 502, recipient: 422, template: 422, parameter: 422, media: 422, window: 409, unknown: 502 };

/** Error thrown by the WhatsApp client. `message` is safe to show; `safe` is safe to store. */
export class WhatsAppApiError extends AppError {
  constructor({ category, message, code, subcode, fbtraceId, retryable = false, httpStatus, userMessage, ambiguous = false, retryAfterMs = 0 }) {
    super(message, { status: STATUS_BY_CATEGORY[category] ?? 502, code: `WHATSAPP_${String(category).toUpperCase()}`, details: { category, whatsappCode: code, retryable } });
    this.name = "WhatsAppApiError";
    this.category = category;
    this.whatsappCode = code;
    this.subcode = subcode;
    this.fbtraceId = fbtraceId;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    // Meta's own explanation for template problems (error_user_msg). Already stripped of credentials.
    this.userMessage = userMessage;
    // True when we cannot know whether Meta accepted the request (timeout, dropped connection, 5xx without an error body).
    // An ambiguous POST must NEVER be retried automatically: the first request may already have been accepted.
    this.ambiguous = ambiguous;
    // Value of Meta's Retry-After header, in milliseconds (0 when absent).
    this.retryAfterMs = retryAfterMs;
  }
  /** What goes into MongoDB: never the raw API response. */
  get safe() {
    return { errorCode: this.whatsappCode !== undefined ? String(this.whatsappCode) : this.category, errorMessage: this.message.slice(0, 280) };
  }
}
