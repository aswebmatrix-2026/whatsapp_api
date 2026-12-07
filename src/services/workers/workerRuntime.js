import { hostname } from "node:os";
import { connectDB, disconnectDB } from "../../lib/db/connect.js";
import { logActivity } from "../activityService.js";
import { getSetting, setSetting } from "../settingsService.js";

/**
 * Shared runtime of the long-running worker processes (campaign worker, scheduler worker).
 *   - one tick at a time, never overlapping; after failures the wait grows (x2 up to 60 s) instead of hammering a broken database
 *   - heartbeat written on its own timer, so it stays fresh even while one tick runs for hours
 *   - graceful shutdown: stop starting new work, let the message being submitted finish, mark the heartbeat stopped
 *   - every error is logged with a timestamp, and (at most once a minute per message) recorded in the activity log
 */
export const heartbeatKey = (name) => `worker.heartbeat.${name}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString();
export const log = (name, level, message) => console[level === "error" ? "error" : "log"](`[${stamp()}] [${name}] ${level.toUpperCase()} ${message}`);

export function startLoop({ name, intervalMs, tick, workerId, heartbeatMs = Math.min(intervalMs, 5000) }) {
  const controller = new AbortController();
  const id = workerId || `${name}@${hostname()}:${process.pid}`;
  const startedAt = stamp();
  const state = { stopped: false, timer: null, running: null, failures: 0, lastError: null, lastTickAt: null, lastLogged: new Map() };

  const beat = (extra = {}) => setSetting(heartbeatKey(name), { at: stamp(), workerId: id, pid: process.pid, host: hostname(), startedAt, intervalMs, lastTickAt: state.lastTickAt, lastError: state.lastError, ...extra }).catch(() => {});
  const heartbeatTimer = setInterval(() => !state.stopped && beat(), heartbeatMs);
  heartbeatTimer.unref?.();

  async function reportError(error) {
    const message = String(error?.message ?? error).slice(0, 280);
    log(name, "error", `${message}${error?.stack ? `\n${error.stack.split("\n").slice(1, 4).join("\n")}` : ""}`);
    const last = state.lastLogged.get(message) ?? 0;
    if (Date.now() - last > 60_000) {
      state.lastLogged.set(message, Date.now());
      await logActivity({ action: "worker.error", entityType: "worker", description: `${name} worker error: ${message}`.slice(0, 290), tone: "danger" }).catch(() => {});
    }
  }

  async function cycle() {
    if (state.stopped) return;
    state.running = (async () => {
      try {
        await beat();
        const result = await tick({ workerId: id, signal: controller.signal });
        state.lastTickAt = stamp();
        state.failures = 0;
        state.lastError = null;
        return result;
      } catch (error) {
        state.failures += 1;
        state.lastError = String(error?.message ?? error).slice(0, 200);
        await reportError(error);
        return undefined;
      }
    })();
    await state.running;
    state.running = null;
    if (state.stopped) return;
    const wait = state.failures ? Math.min(60_000, intervalMs * 2 ** Math.min(state.failures, 6)) : intervalMs;
    state.timer = setTimeout(cycle, wait);
  }
  cycle();

  return {
    id,
    signal: controller.signal,
    /** Stops after the current tick (which is told to wind down). Resolves when it has, or after timeoutMs. */
    async stop({ timeoutMs = 30_000 } = {}) {
      if (state.stopped) return;
      state.stopped = true;
      clearTimeout(state.timer);
      clearInterval(heartbeatTimer);
      controller.abort();
      let clean = true;
      if (state.running) clean = (await Promise.race([state.running.then(() => true), sleep(timeoutMs).then(() => false)])) !== false;
      await beat({ stoppedAt: stamp() });
      return { clean };
    },
  };
}

/** For `node workers/xxx.js`: connects, starts the loop, handles Ctrl+C / SIGTERM and crashes. */
export async function runWorker({ name, intervalMs, tick }) {
  await connectDB();
  const loop = startLoop({ name, intervalMs, tick });
  log(name, "info", `started as ${loop.id} (checks every ${intervalMs} ms). Press Ctrl+C to stop.`);
  let shuttingDown = false;
  const shutdown = async (reason, code = 0) => {
    if (shuttingDown) {
      log(name, "error", "second signal: exiting immediately");
      process.exit(1);
    }
    shuttingDown = true;
    log(name, "info", `${reason}: finishing the message being submitted, then stopping...`);
    const force = setTimeout(() => { log(name, "error", "shutdown timed out"); process.exit(1); }, Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) + 5000 || 35_000);
    force.unref?.();
    const result = await loop.stop({ timeoutMs: Number(process.env.WORKER_SHUTDOWN_TIMEOUT_MS) || 30_000 });
    await disconnectDB().catch(() => {});
    log(name, "info", result?.clean === false ? "stopped (work in progress did not finish in time; it will be recovered)" : "stopped cleanly");
    process.exit(result?.clean === false ? 1 : code);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (error) => { log(name, "error", `uncaught exception: ${error.stack || error.message}`); shutdown("crash", 1); });
  process.on("unhandledRejection", (error) => log(name, "error", `unhandled rejection: ${error?.stack || error}`));
  return loop;
}

/** Reads a worker's heartbeat. `alive` = beat is recent and the worker did not announce a stop. */
export async function readHeartbeat(name) {
  const beat = await getSetting(heartbeatKey(name));
  if (!beat?.at) return { alive: false, lastBeatAt: null };
  const at = new Date(beat.at);
  const intervalMs = Number(beat.intervalMs) || 5000;
  const stopped = Boolean(beat.stoppedAt);
  return { alive: !stopped && Date.now() - at.getTime() < Math.max(20_000, intervalMs * 4), lastBeatAt: at, startedAt: beat.startedAt, workerId: beat.workerId, pid: beat.pid, lastTickAt: beat.lastTickAt, lastError: beat.lastError, stopped };
}
