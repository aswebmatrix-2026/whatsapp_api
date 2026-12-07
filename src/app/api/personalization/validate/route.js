import { adminRoute, json, readJson } from "@/lib/auth/guard";
import { validatePersonalization } from "@/services/personalizationService";

/** body: { text?, templateId?, mapping?, groupIds? } -> validates {{variables}} / template parameters against real contact data. */
export const POST = adminRoute(async (request) => json(await validatePersonalization(await readJson(request))));
