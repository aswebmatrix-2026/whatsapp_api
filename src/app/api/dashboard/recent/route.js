import { adminRoute, json } from "@/lib/auth/guard";
import { getRecent } from "@/services/dashboardService";

export const GET = adminRoute(async () => json(await getRecent()));
