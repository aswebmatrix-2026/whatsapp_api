import { adminRoute, json } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { COMMON_TIMEZONES, displayTimezone } from "@/lib/utils/timezone";
import { listSchedules } from "@/services/scheduleService";
import { getWorkerHealth } from "@/services/campaigns/campaignController";

/** Scheduled campaigns (default: pending + processing). Times are UTC instants; `displayTimezone` says how to show them. */
export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p, { defaultLimit: 25 });
  const result = await listSchedules({ page, limit, status: p.get("status") || undefined });
  return json({ ...result, timezones: COMMON_TIMEZONES, defaultTimezone: displayTimezone(), worker: await getWorkerHealth() });
});
