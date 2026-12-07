import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { validateTemplateUsage } from "@/services/templateValidationService";

/** Checks a template against campaign rules: status, language, variables, header and button parameters. */
export const POST = adminRoute(async (request, { params }) => {
  const body = await readJson(request);
  return json(await validateTemplateUsage({ templateId: (await params).id, mapping: body.mapping || {}, headerMediaId: body.headerMediaId, couponCode: body.couponCode, groupIds: Array.isArray(body.groupIds) ? body.groupIds : [], language: body.language }));
});
