import { adminRoute, json } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { listCampaignRecipients } from "@/services/campaigns/campaignController";

export const GET = adminRoute(async (request, { params }) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p, { defaultLimit: 25 });
  return json(await listCampaignRecipients((await params).id, { page, limit, status: p.get("status") || undefined, search: p.get("search") || undefined }));
});
