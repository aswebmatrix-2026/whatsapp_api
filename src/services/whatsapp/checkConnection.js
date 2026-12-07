import { WhatsAppApiError } from "./errors.js";
import { graphRequest } from "./whatsappClient.js";
import { saveLastCheck } from "./credentials.js";

const PHONE_FIELDS = "verified_name,display_phone_number,quality_rating,code_verification_status,platform_type";

const step = (name, ok, message, extra = {}) => ({ name, ok, message, ...extra });
const fail = (error) => (error instanceof WhatsAppApiError ? error : new WhatsAppApiError({ category: "unknown", message: "Unexpected error while checking the connection" }));

/**
 * Checks the token, the Phone Number ID, the Business Account ID and the webhook subscription.
 * Never throws for API problems; it reports each step so the admin can see what to fix.
 */
export async function checkConnection({ credentials, persist = true }) {
  const steps = [];
  let phone = null;
  let waba = null;
  let tokenOk = false;

  try {
    const data = await graphRequest({ credentials, path: credentials.phoneNumberId, query: { fields: PHONE_FIELDS } });
    tokenOk = true;
    phone = { id: data.id, verifiedName: data.verified_name, displayPhoneNumber: data.display_phone_number, qualityRating: data.quality_rating, codeVerificationStatus: data.code_verification_status, platformType: data.platform_type };
    steps.push(step("access_token", true, "Access token is valid"));
    steps.push(step("phone_number", true, `Phone number ${phone.displayPhoneNumber || credentials.phoneNumberId} found${phone.verifiedName ? ` (${phone.verifiedName})` : ""}`));
  } catch (error) {
    const e = fail(error);
    if (e.category === "auth" || e.category === "permission" || e.category === "network" || e.category === "server" || e.category === "rate_limit") {
      steps.push(step("access_token", false, e.message, { category: e.category }));
    } else {
      tokenOk = true;
      steps.push(step("access_token", true, "Access token was accepted"));
      steps.push(step("phone_number", false, e.message, { category: e.category }));
    }
  }

  if (tokenOk && credentials.businessAccountId) {
    try {
      const data = await graphRequest({ credentials, path: credentials.businessAccountId, query: { fields: "id,name,currency,timezone_id" } });
      waba = { id: data.id, name: data.name, currency: data.currency };
      steps.push(step("business_account", true, `Business account found${waba.name ? ` (${waba.name})` : ""}`));
    } catch (error) {
      steps.push(step("business_account", false, fail(error).message, { category: fail(error).category }));
    }
    if (waba) {
      try {
        const numbers = await graphRequest({ credentials, path: `${credentials.businessAccountId}/phone_numbers`, query: { fields: "id" } });
        const belongs = (numbers.data || []).some((n) => n.id === credentials.phoneNumberId);
        steps.push(step("phone_in_account", belongs, belongs ? "Phone number belongs to this business account" : "This Phone Number ID is not part of the Business Account ID you entered"));
      } catch {
        steps.push(step("phone_in_account", false, "Could not confirm the phone number belongs to this business account"));
      }
      try {
        const subs = await graphRequest({ credentials, path: `${credentials.businessAccountId}/subscribed_apps` });
        const subscribed = credentials.appId ? (subs.data || []).some((s) => String(s.whatsapp_business_api_data?.id) === String(credentials.appId)) : (subs.data || []).length > 0;
        steps.push(step("webhook_subscription", subscribed, subscribed ? "App is subscribed to this account's webhooks" : "App is not subscribed to webhooks yet. Use \"Subscribe webhooks\" so delivery updates arrive", { optional: true }));
      } catch (error) {
        steps.push(step("webhook_subscription", false, fail(error).message, { optional: true }));
      }
    }
  }

  const ok = steps.filter((s) => !s.optional).every((s) => s.ok) && Boolean(phone) && Boolean(waba || !credentials.businessAccountId);
  const result = { ok, checkedAt: new Date().toISOString(), steps, phone, waba };
  if (persist) {
    await saveLastCheck({ ok, checkedAt: result.checkedAt, displayPhoneNumber: phone?.displayPhoneNumber ?? null, verifiedName: phone?.verifiedName ?? null, qualityRating: phone?.qualityRating ?? null, failed: steps.filter((s) => !s.ok && !s.optional).map((s) => s.message).slice(0, 3) });
  }
  return result;
}

/** Subscribes this app to the Business Account's webhooks (needed for delivery and read updates). */
export async function subscribeWebhooks({ credentials }) {
  const data = await graphRequest({ credentials, method: "POST", path: `${credentials.businessAccountId}/subscribed_apps` });
  return { success: data.success !== false };
}
