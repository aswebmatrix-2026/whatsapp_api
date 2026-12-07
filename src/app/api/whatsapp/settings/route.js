import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { logActivity } from "@/services/activityService";
import { getPublicSettings, saveSettings } from "@/services/whatsapp/credentials";

/** Never returns the access token, app secret or verify token. Only "is set" and the last 4 characters. */
export const GET = adminRoute(async () => json({ settings: await getPublicSettings() }));

/**
 * Partial update. Omitted fields stay as they are. Secrets are write-only.
 * body: { appId?, businessAccountId?, phoneNumberId?, apiVersion?, accessToken?, appSecret?, webhookVerifyToken?, clear?: [...] }
 */
export const PUT = adminRoute(async (request, { admin }) => {
  const body = await readJson(request, 8192);
  const settings = await saveSettings(body, admin._id);
  const touched = Object.keys(body).filter((k) => k !== "clear" && body[k] !== undefined && body[k] !== "");
  await logActivity({ actorId: admin._id, action: "whatsapp.settings_updated", description: `WhatsApp settings updated (${touched.join(", ") || "no changes"})`, tone: "warning", ipAddress: auditContext(request, admin).ip });
  return json({ settings });
});
