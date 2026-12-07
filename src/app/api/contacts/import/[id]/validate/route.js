import { adminRoute, json } from "@/lib/auth/guard";
import { validateImport } from "@/services/importService";

export const POST = adminRoute(async (_request, { admin, params }) => json(await validateImport((await params).id, admin._id)));
