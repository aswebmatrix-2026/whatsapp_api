import { adminRoute, json } from "@/lib/auth/guard";
import { getCharts } from "@/services/dashboardService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  return json(await getCharts({ range: p.get("range") || undefined, from: p.get("from") || undefined, to: p.get("to") || undefined }));
});
