import { hostname } from "node:os";
import { connectDB } from "../../lib/db/connect.js";
import { Campaign } from "../../models/index.js";
import { runWorker, startLoop } from "../workers/workerRuntime.js";
import { processCampaign } from "./campaignProcessor.js";
import { recoverStaleSending } from "./retryManager.js";

/**
 * Campaign worker: sends the campaigns that are "queued" or "running". It does NOT start schedules (that is the scheduler's job),
 * so a campaign that is still "scheduled" is never touched here.
 * Safe to run in several processes: a campaign is protected by a lease, a recipient by an atomic claim.
 */
export const intervalMs = () => Number(process.env.CAMPAIGN_WORKER_INTERVAL_MS) || 5000;

/** Jobs that can be picked up: queued, or running with a lease that expired (its worker died). */
export const findRunnableCampaigns = () => Campaign.find({ status: { $in: ["queued", "running"] } }).sort({ confirmedAt: 1 }).select("_id").lean();

export async function workerTick({ workerId, hooks, ignoreThrottle = false, signal } = {}) {
  await connectDB();
  const id = workerId || `${hostname()}:${process.pid}`;
  const recovered = await recoverStaleSending();
  const results = [];
  for (const { _id } of await findRunnableCampaigns()) {
    if (signal?.aborted) break;
    const result = await processCampaign(_id, { workerId: id, hooks, ignoreThrottle, signal });
    if (result.outcome !== "skipped") results.push({ campaignId: String(_id), ...result });
  }
  return { recovered, results };
}

export const startCampaignWorker = (options = {}) => startLoop({ name: "campaign", intervalMs: options.intervalMs ?? intervalMs(), tick: workerTick });
export const runCampaignWorker = () => runWorker({ name: "campaign", intervalMs: intervalMs(), tick: workerTick });
