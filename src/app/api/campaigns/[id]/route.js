import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { deleteCampaign, getCampaign, updateCampaign } from "@/services/campaignService";

export const GET = adminRoute(async (_request, { params }) => json({ campaign: await getCampaign((await params).id) }));
export const PATCH = adminRoute(async (request, { params }) => json({ campaign: await updateCampaign((await params).id, await readJson(request)) }));
export const DELETE = adminRoute(async (_request, { params }) => json(await deleteCampaign((await params).id)));
