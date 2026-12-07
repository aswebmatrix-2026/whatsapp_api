import { adminRoute, auditContext, json } from "@/lib/auth/guard";
import { loadCredentials } from "@/services/whatsapp/credentials";
import { submitTemplate } from "@/services/whatsapp/templateSubmission";

/** Sends a local draft to Meta for review. The result is "pending". Approval can only come from Meta. */
export const POST = adminRoute(async (request, { admin, params }) => {
  const credentials = await loadCredentials({ needs: ["accessToken", "businessAccountId", "appId"] });
  const template = await submitTemplate((await params).id, { credentials, adminId: admin._id, ip: auditContext(request, admin).ip });
  return json({ template, note: "Submitted. Meta usually reviews templates within minutes to a day. Sync or press Refresh status to see the decision." }, 201);
});
