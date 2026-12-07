import mongoose from "mongoose";
import { connectDB } from "../lib/db/connect.js";
import { models } from "../models/index.js";

const STATES = ["disconnected", "connected", "connecting", "disconnecting"];

/** Pings MongoDB and counts documents per model. Output contains no credentials or host names. */
export async function checkDatabase() {
  const startedAt = Date.now();
  try {
    await connectDB();
    const db = mongoose.connection.db;
    await db.command({ ping: 1 });
    const latencyMs = Date.now() - startedAt;
    const info = await db.admin().serverInfo();

    const collections = await Promise.all(
      Object.entries(models).map(async ([name, Model]) => ({ model: name, documents: await Model.estimatedDocumentCount() })),
    );

    return {
      ok: true,
      status: STATES[mongoose.connection.readyState] ?? "unknown",
      latencyMs,
      database: mongoose.connection.name,
      serverVersion: info.version,
      models: collections,
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    return { ok: false, status: STATES[mongoose.connection.readyState] ?? "unknown", error: error.code || "DB_UNAVAILABLE", message: "Database is not reachable", checkedAt: new Date().toISOString() };
  }
}
