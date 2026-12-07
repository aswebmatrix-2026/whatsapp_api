import { adminRoute, json } from "@/lib/auth/guard";
import { checkConnection } from "@/services/whatsapp/checkConnection";
import { loadCredentials } from "@/services/whatsapp/credentials";

/** Calls Meta with the saved credentials and reports each step. The response never contains a credential. */
export const POST = adminRoute(async () => {
  const credentials = await loadCredentials({ needs: ["accessToken", "phoneNumberId", "businessAccountId"] });
  return json(await checkConnection({ credentials }));
});
