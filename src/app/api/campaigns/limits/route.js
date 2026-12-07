import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { defaultSettings, dailyHeadroom, fetchAccountLimits, getManualDailyCap, setManualDailyCap } from "@/services/campaigns/campaignLimits";
import { getWorkerHealth } from "@/services/campaigns/campaignController";

/** Account defaults, what Meta reports for this phone number, the daily limit being enforced, and whether the worker is alive. */
export const GET = adminRoute(async (request) => {
  const force = request.nextUrl.searchParams.get("refresh") === "1";
  const account = await fetchAccountLimits({ force });
  return json({ defaults: defaultSettings(), account, manualDailyCap: await getManualDailyCap(), daily: await dailyHeadroom({ limits: account }), worker: await getWorkerHealth() });
});

/** Body: { dailyCap: number | null }. Sets (or clears) the daily messaging limit this app enforces. */
export const PUT = adminRoute(async (request, { admin }) => {
  const body = await readJson(request);
  await setManualDailyCap(body.dailyCap, auditContext(request, admin).actorId);
  return json({ manualDailyCap: await getManualDailyCap() });
});
