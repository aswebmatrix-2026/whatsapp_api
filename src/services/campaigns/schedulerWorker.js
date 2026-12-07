import { connectDB } from "../../lib/db/connect.js";
import { runSchedulerTick } from "../scheduleService.js";
import { runWorker, startLoop } from "../workers/workerRuntime.js";

/**
 * Scheduler worker: at the scheduled time (UTC) it moves a campaign from "scheduled" to "queued". It never sends a message.
 * Also recovers jobs whose scheduler died and retries temporary failures. Safe to run several (claims are atomic).
 */
export const intervalMs = () => Number(process.env.SCHEDULER_INTERVAL_MS) || 5000;

export async function schedulerTick({ workerId } = {}) {
  await connectDB();
  return runSchedulerTick({ workerId });
}

export const startSchedulerWorker = (options = {}) => startLoop({ name: "scheduler", intervalMs: options.intervalMs ?? intervalMs(), tick: schedulerTick });
export const runSchedulerWorker = () => runWorker({ name: "scheduler", intervalMs: intervalMs(), tick: schedulerTick });
