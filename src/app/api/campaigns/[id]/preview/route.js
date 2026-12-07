import { adminRoute, json } from "@/lib/auth/guard";
import { buildPreview } from "@/services/campaigns/campaignPreview";

export const GET = adminRoute(async (_request, { params }) => json(await buildPreview((await params).id)));
