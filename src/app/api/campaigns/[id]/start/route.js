import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { startCampaign } from "@/services/campaigns/campaignController";

/** Final confirmation. Body: { confirm: true, expectedEligible: <count shown in the preview>, scheduleAt?: ISO date }. */
export const POST = adminRoute(async (request, { params, admin }) => json(await startCampaign((await params).id, await readJson(request), auditContext(request, admin))));
