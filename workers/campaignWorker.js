/**
 * Campaign worker process:  npm run worker
 * Sends queued campaigns. Run it in its own terminal, next to `npm run dev` and `npm run scheduler`.
 */
import { runCampaignWorker } from "../src/services/campaigns/campaignWorker.js";

runCampaignWorker().catch((error) => {
  console.error(`[campaign] could not start: ${error.message}`);
  process.exit(1);
});
