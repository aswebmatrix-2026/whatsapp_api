import { createHmac } from "node:crypto";
import { WhatsAppApiError, mapGraphError } from "./errors.js";
import { graphBaseUrl, redact } from "./credentials.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoffBase = () => Number(process.env.WHATSAPP_RETRY_BASE_MS) || 400;
const defaultTimeout = () => Number(process.env.WHATSAPP_REQUEST_TIMEOUT_MS) || 20_000;
// Errors that prove the request never left this machine (so it cannot have been accepted by Meta).
const NEVER_SENT_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ERR_INVALID_URL", "ERR_INVALID_PROTOCOL"]);
const neverSent = (error) => NEVER_SENT_CODES.has(error?.cause?.code) || NEVER_SENT_CODES.has(error?.code);

/**
 * One call to the Meta Graph API.
 *  - The token travels in the Authorization header, never in the URL.
 *  - appsecret_proof is added when an app secret is saved (needed if "Require App Secret" is on in Meta).
 *  - GET requests retry on temporary errors. POST sends are NOT retried by default, because a retry after a
 *    timeout could deliver the same message twice.
 */
export async function graphRequest({ credentials, method = "GET", path, query = {}, json, form, rawBody, extraHeaders = {}, authScheme = "Bearer", timeoutMs, retries }) {
  const maxRetries = retries ?? (method === "GET" ? 2 : 0);
  const url = new URL(`${graphBaseUrl()}/${credentials.apiVersion}/${path.replace(/^\/+/, "")}`);
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  if (credentials.appSecret) url.searchParams.set("appsecret_proof", createHmac("sha256", credentials.appSecret).update(credentials.accessToken).digest("hex"));

  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs ?? defaultTimeout()),
        headers: { Authorization: `${authScheme} ${credentials.accessToken}`, Accept: "application/json", ...(json ? { "Content-Type": "application/json" } : {}), ...extraHeaders },
        body: json ? JSON.stringify(json) : rawBody ?? form,
      });
    } catch (error) {
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      const failure = new WhatsAppApiError({ category: "network", message: timedOut ? "WhatsApp did not answer in time. The message may or may not have been accepted; check the message log before retrying." : "Could not reach WhatsApp. Check your server's internet connection.", retryable: method === "GET", ambiguous: method !== "GET" && !neverSent(error) });
      if (attempt < maxRetries && method === "GET") {
        await sleep(backoffBase() * 2 ** attempt);
        continue;
      }
      throw failure;
    }

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (response.ok && !data?.error) return data ?? {};

    const mapped = mapGraphError(response.status, data?.error);
    const retryAfter = Number(response.headers.get("retry-after")) * 1000 || 0;
    if (mapped.retryable && attempt < maxRetries) {
      await sleep(Math.max(retryAfter, backoffBase() * 2 ** attempt));
      continue;
    }
    // Meta's own error text is kept only in the server log, with credentials removed.
    if (data?.error?.message) console.error(`[whatsapp] ${method} ${path} -> ${response.status} code ${data.error.code}: ${redact(data.error.message, credentials).slice(0, 200)}`);
    const userText = [data?.error?.error_user_title, data?.error?.error_user_msg].filter(Boolean).join(": ");
    // A 5xx without a Meta error body (gateway error, proxy) does not prove the request was refused.
    const noErrorBody = !data?.error;
    throw new WhatsAppApiError({ ...mapped, httpStatus: response.status, retryAfterMs: retryAfter, ambiguous: method !== "GET" && response.status >= 500 && noErrorBody, userMessage: userText ? redact(userText, credentials).replace(/[\u0000-\u001f]/g, " ").slice(0, 300) : undefined });
  }
}
