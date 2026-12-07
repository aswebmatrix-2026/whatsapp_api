import { adminRoute, json } from "@/lib/auth/guard";
import { checkDatabase } from "@/services/healthService";

/** Database health check. Only authenticated admins can call it (401 otherwise). */
export const GET = adminRoute(async () => {
  const report = await checkDatabase();
  return json(report, report.ok ? 200 : 503);
});
