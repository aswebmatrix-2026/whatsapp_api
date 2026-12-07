import { adminRoute, json } from "@/lib/auth/guard";
import { generateVerifyToken, getPublicSettings } from "@/services/whatsapp/credentials";

/** Creates a new webhook verify token. It is returned ONCE here (paste it into Meta) and stored encrypted. */
export const POST = adminRoute(async (_request, { admin }) => {
  const token = await generateVerifyToken(admin._id);
  return json({ webhookVerifyToken: token, settings: await getPublicSettings(), note: "Copy this now. It cannot be shown again." }, 201);
});
