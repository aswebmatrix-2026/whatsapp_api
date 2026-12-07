import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { cancelCampaign } from "@/services/campaigns/campaignController";
import { updateSchedule } from "@/services/scheduleService";

/** Edit a pending schedule. Body: { scheduleLocal: "2026-12-10T10:00", timezone: "Asia/Kolkata" } */
export const PATCH = adminRoute(async (request, { params, admin }) => {
  const schedule = await updateSchedule((await params).campaignId, await readJson(request), auditContext(request, admin));
  return json({ schedule });
});

/** Cancels the scheduled campaign (and its schedule). */
export const DELETE = adminRoute(async (request, { params, admin }) => json(await cancelCampaign((await params).campaignId, auditContext(request, admin))));
