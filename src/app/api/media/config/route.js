import { adminRoute, json } from "@/lib/auth/guard";
import { getMediaConfig } from "@/services/mediaService";

/** Whether Cloudinary is configured plus the upload rules. Contains no keys or secrets. */
export const GET = adminRoute(async () => json(getMediaConfig()));
