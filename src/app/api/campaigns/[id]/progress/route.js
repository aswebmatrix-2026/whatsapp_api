import { adminRoute, json } from "@/lib/auth/guard";
import { getProgress } from "@/services/campaigns/campaignController";

export const GET = adminRoute(async (_request, { params }) => json(await getProgress((await params).id)));
