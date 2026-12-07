import mongoose from "mongoose";
import { AppError } from "../errors.js";

/**
 * Cached MongoDB connection.
 * In development Next.js reloads modules on every change; storing the cache on
 * `globalThis` prevents a new connection pool being opened on each reload.
 */
const cache = (globalThis.__mongooseCache ??= { conn: null, promise: null });

/** Removes credentials from anything that might contain a connection string. */
function redact(text) {
  return String(text).replace(/mongodb(\+srv)?:\/\/[^\s'"]+/gi, "mongodb://<redacted>");
}

export function isDbConfigured() {
  return Boolean(process.env.MONGODB_URI);
}

export async function connectDB() {
  if (cache.conn && mongoose.connection.readyState === 1) return cache.conn;

  // Connection dropped or never made: start fresh.
  if (cache.conn && mongoose.connection.readyState !== 1) {
    cache.conn = null;
    cache.promise = null;
  }

  if (!cache.promise) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new AppError("MONGODB_URI is not set. Add it to .env.local.", { status: 503, code: "DB_NOT_CONFIGURED" });
    }

    cache.promise = mongoose
      .connect(uri, {
        dbName: process.env.MONGODB_DB_NAME || undefined,
        bufferCommands: false,
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 8000,
        socketTimeoutMS: 45000,
        // Indexes are created automatically in development only. In production run `npm run db:indexes`.
        autoIndex: process.env.NODE_ENV !== "production",
      })
      .catch((error) => {
        cache.promise = null; // allow a retry on the next request
        console.error("[db] connection failed:", redact(error.message));
        throw new AppError("Database connection failed", { status: 503, code: "DB_UNAVAILABLE" });
      });
  }

  try {
    cache.conn = await cache.promise;
  } catch (error) {
    cache.promise = null;
    throw error;
  }
  return cache.conn;
}

export async function disconnectDB() {
  if (cache.conn || mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  cache.conn = null;
  cache.promise = null;
}
