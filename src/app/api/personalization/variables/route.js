import { adminRoute, json } from "@/lib/auth/guard";
import { BUILTIN_VARIABLES } from "@/lib/personalization";
import { listCustomFieldKeys } from "@/services/personalizationService";

export const GET = adminRoute(async () => json({ builtin: BUILTIN_VARIABLES, custom: await listCustomFieldKeys() }));
