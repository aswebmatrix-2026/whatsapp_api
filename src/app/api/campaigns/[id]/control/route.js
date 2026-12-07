import { adminRoute, auditContext, json, readJson } from "@/lib/auth/guard";
import { badRequest } from "@/lib/errors";
import { cancelCampaign, pauseCampaign, resumeCampaign, retryFailed, returnToDraft } from "@/services/campaigns/campaignController";

const ACTIONS = { pause: pauseCampaign, resume: resumeCampaign, cancel: cancelCampaign, retry_failed: retryFailed, return_to_draft: returnToDraft };

/** Body: { action: "pause" | "resume" | "cancel" | "retry_failed" | "return_to_draft" } */
export const POST = adminRoute(async (request, { params, admin }) => {
  const { action } = await readJson(request);
  if (!ACTIONS[action]) throw badRequest(`action must be one of: ${Object.keys(ACTIONS).join(", ")}`);
  return json(await ACTIONS[action]((await params).id, auditContext(request, admin)));
});
