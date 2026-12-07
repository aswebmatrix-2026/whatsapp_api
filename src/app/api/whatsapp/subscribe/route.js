import { adminRoute, json } from "@/lib/auth/guard";
import { loadCredentials } from "@/services/whatsapp/credentials";
import { subscribeWebhooks } from "@/services/whatsapp/checkConnection";

export const POST = adminRoute(async () => json(await subscribeWebhooks({ credentials: await loadCredentials({ needs: ["accessToken", "businessAccountId"] }) })));
