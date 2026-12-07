import { adminRoute, json } from "@/lib/auth/guard";
import { loadCredentials } from "@/services/whatsapp/credentials";
import { refreshTemplateStatus } from "@/services/whatsapp/templateSubmission";

export const POST = adminRoute(async (_request, { params }) => json({ template: await refreshTemplateStatus((await params).id, { credentials: await loadCredentials({ needs: ["accessToken"] }) }) }));
