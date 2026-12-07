import { adminRoute, json } from "@/lib/auth/guard";
import { getTemplateStats } from "@/services/templateService";
import { getLastSync } from "@/services/whatsapp/templates";

export const GET = adminRoute(async () => json({ ...(await getTemplateStats()), lastSync: await getLastSync() }));
