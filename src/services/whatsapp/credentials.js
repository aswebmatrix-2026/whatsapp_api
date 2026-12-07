import { randomBytes } from "node:crypto";
import { AppError, badRequest } from "../../lib/errors.js";
import { deleteSetting, getSecret, getSecretStatus, getSetting, setSecret, setSetting } from "../settingsService.js";

/**
 * WhatsApp credentials. Non-secret IDs are plain settings. The access token, app secret and webhook verify token
 * are encrypted (AES-256-GCM, key in SETTINGS_ENCRYPTION_KEY) and can never be read back through the API.
 */
export const KEYS = {
  appId: "whatsapp.app_id",
  businessAccountId: "whatsapp.business_account_id",
  phoneNumberId: "whatsapp.phone_number_id",
  apiVersion: "whatsapp.api_version",
  accessToken: "whatsapp.access_token",
  appSecret: "whatsapp.app_secret",
  webhookVerifyToken: "whatsapp.webhook_verify_token",
  lastCheck: "whatsapp.last_check",
};
const PLAIN = ["appId", "businessAccountId", "phoneNumberId", "apiVersion"];
const SECRET = ["accessToken", "appSecret", "webhookVerifyToken"];

const ID_RE = /^\d{5,25}$/;
const VERSION_RE = /^v\d{1,2}\.\d{1,2}$/;

/** Graph API host. Override only for tests or a private gateway. Plain http is allowed for localhost only. */
export function graphBaseUrl() {
  const raw = (process.env.WHATSAPP_GRAPH_BASE_URL || "https://graph.facebook.com").replace(/\/+$/, "");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new AppError("WHATSAPP_GRAPH_BASE_URL is not a valid URL", { status: 500, code: "WHATSAPP_CONFIG" });
  }
  const local = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new AppError("WHATSAPP_GRAPH_BASE_URL must use https", { status: 500, code: "WHATSAPP_CONFIG" });
  return raw;
}

/** API version used when none is saved. Meta retires old versions, so check developers.facebook.com/docs/graph-api/changelog. */
export function defaultApiVersion() {
  return VERSION_RE.test(process.env.WHATSAPP_API_VERSION || "") ? process.env.WHATSAPP_API_VERSION : "v25.0";
}

export function webhookCallbackUrl() {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  return `${base}/api/webhooks/whatsapp`;
}

/** Safe for the browser: IDs and "is it set / last 4" for secrets. */
export async function getPublicSettings() {
  const [appId, businessAccountId, phoneNumberId, apiVersion, lastCheck, token, appSecret, verifyToken] = await Promise.all([
    ...PLAIN.map((k) => getSetting(KEYS[k])),
    getSetting(KEYS.lastCheck),
    ...SECRET.map((k) => getSecretStatus(KEYS[k])),
  ]);
  const secretView = (s) => ({ isSet: Boolean(s.isSet), last4: s.last4 || "" });
  return {
    appId: appId || "",
    businessAccountId: businessAccountId || "",
    phoneNumberId: phoneNumberId || "",
    apiVersion: apiVersion || defaultApiVersion(),
    accessToken: secretView(token),
    appSecret: secretView(appSecret),
    webhookVerifyToken: secretView(verifyToken),
    configured: Boolean(token.isSet && phoneNumberId && businessAccountId),
    webhookReady: Boolean(verifyToken.isSet && appSecret.isSet),
    lastCheck: lastCheck || null,
    webhookCallbackUrl: webhookCallbackUrl(),
  };
}

function validate(input) {
  const problems = {};
  const text = (v) => (typeof v === "string" ? v.trim() : v);
  for (const field of ["appId", "businessAccountId", "phoneNumberId"]) {
    const v = text(input[field]);
    if (v !== undefined && v !== "" && !ID_RE.test(String(v))) problems[field] = "Must be the numeric ID shown in Meta (digits only)";
  }
  const version = text(input.apiVersion);
  if (version !== undefined && version !== "" && !VERSION_RE.test(version)) problems.apiVersion = "Use a version like v25.0";
  const token = input.accessToken;
  if (token !== undefined && token !== "") {
    if (typeof token !== "string" || token.trim().length < 20 || token.length > 1000 || /\s/.test(token.trim())) problems.accessToken = "This does not look like a Meta access token (20+ characters, no spaces)";
  }
  const secret = input.appSecret;
  if (secret !== undefined && secret !== "" && (typeof secret !== "string" || !/^[A-Za-z0-9]{16,64}$/.test(secret.trim()))) problems.appSecret = "App secret is 16 to 64 letters and numbers";
  const verify = input.webhookVerifyToken;
  if (verify !== undefined && verify !== "" && (typeof verify !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(verify.trim()))) problems.webhookVerifyToken = "Use 8 to 100 letters, numbers, dashes or underscores";
  if (Object.keys(problems).length) throw badRequest("Please correct the highlighted fields", problems);
}

/**
 * Partial update. A field that is omitted or an empty secret is left unchanged.
 * To remove something, list it in `clear`, e.g. { clear: ["accessToken"] }.
 */
export async function saveSettings(input = {}, adminId = null) {
  validate(input);
  const clear = Array.isArray(input.clear) ? input.clear.filter((k) => [...PLAIN, ...SECRET].includes(k)) : [];
  for (const field of PLAIN) {
    const value = typeof input[field] === "string" ? input[field].trim() : undefined;
    if (clear.includes(field) || value === "") await deleteSetting(KEYS[field]);
    else if (value !== undefined) await setSetting(KEYS[field], value, adminId);
  }
  for (const field of SECRET) {
    if (clear.includes(field)) await deleteSetting(KEYS[field]);
    else if (typeof input[field] === "string" && input[field].trim()) await setSecret(KEYS[field], input[field].trim(), adminId);
  }
  return getPublicSettings();
}

/** Creates a random verify token, stores it encrypted and returns it ONCE so it can be pasted into Meta. */
export async function generateVerifyToken(adminId = null) {
  const token = randomBytes(24).toString("base64url");
  await setSecret(KEYS.webhookVerifyToken, token, adminId);
  return token;
}

/** SERVER-ONLY. Decrypted credentials for calling Meta. Never send this object to the browser. */
export async function loadCredentials({ needs = ["accessToken", "phoneNumberId"] } = {}) {
  const [accessToken, appSecret, phoneNumberId, businessAccountId, appId, apiVersion] = await Promise.all([
    getSecret(KEYS.accessToken),
    getSecret(KEYS.appSecret),
    getSetting(KEYS.phoneNumberId),
    getSetting(KEYS.businessAccountId),
    getSetting(KEYS.appId),
    getSetting(KEYS.apiVersion),
  ]);
  const creds = { accessToken, appSecret, phoneNumberId, businessAccountId, appId, apiVersion: apiVersion || defaultApiVersion() };
  const labels = { accessToken: "Access Token", phoneNumberId: "Phone Number ID", businessAccountId: "WhatsApp Business Account ID", appId: "Meta App ID" };
  const missing = needs.filter((k) => !creds[k]).map((k) => labels[k] || k);
  if (missing.length) throw new AppError(`WhatsApp is not configured. Add: ${missing.join(", ")} in WhatsApp Settings`, { status: 400, code: "WHATSAPP_NOT_CONFIGURED" });
  return creds;
}

export const getVerifyToken = () => getSecret(KEYS.webhookVerifyToken);
export const getAppSecret = () => getSecret(KEYS.appSecret);
export const saveLastCheck = (result) => setSetting(KEYS.lastCheck, result);

/** Removes any credential text from a string before it is logged or returned. */
export function redact(text, creds = {}) {
  let out = String(text ?? "");
  for (const secret of [creds.accessToken, creds.appSecret]) if (secret && secret.length >= 8) out = out.split(secret).join("***");
  return out;
}
