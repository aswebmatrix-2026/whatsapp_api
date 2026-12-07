/**
 * Scheduler process:  npm run scheduler
 * Starts campaigns at their scheduled time. Run it in its own terminal, next to `npm run dev` and `npm run worker`.
 */
import { runSchedulerWorker } from "../src/services/campaigns/schedulerWorker.js";

runSchedulerWorker().catch((error) => {
  console.error(`[scheduler] could not start: ${error.message}`);
  process.exit(1);
});
