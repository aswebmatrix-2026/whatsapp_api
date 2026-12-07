import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { parsePagination } from "@/lib/db/paginate";
import { createCampaign, listCampaigns } from "@/services/campaignService";

export const GET = adminRoute(async (request) => {
  const p = request.nextUrl.searchParams;
  const { page, limit } = parsePagination(p);
  return json(await listCampaigns({ page, limit, status: p.get("status") || undefined, search: p.get("search") || undefined, sort: p.get("sort") || undefined }));
});

/** Creates a DRAFT campaign. Template campaigns must use an approved template with every variable, header and button filled in. */
export const POST = adminRoute(async (request) => json({ campaign: await createCampaign(await readJson(request)) }, 201));
