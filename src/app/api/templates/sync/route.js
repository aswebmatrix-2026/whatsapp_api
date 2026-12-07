import { adminRoute, auditContext, json } from "@/lib/auth/guard";
import { logActivity } from "@/services/activityService";
import { loadCredentials } from "@/services/whatsapp/credentials";
import { syncTemplates } from "@/services/whatsapp/templates";

/** Pulls the templates (and their approval status) from Meta into the database. */
export const POST = adminRoute(async (request, { admin }) => {
  const result = await syncTemplates({ credentials: await loadCredentials({ needs: ["accessToken", "businessAccountId"] }) });
  await logActivity({ actorId: admin._id, action: "whatsapp.templates_synced", description: `Templates synced: ${result.fetched} found, ${result.created} new, ${result.updated} updated`, tone: "info", ipAddress: auditContext(request, admin).ip });
  return json(result);
});
