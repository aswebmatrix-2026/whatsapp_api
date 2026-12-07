import { AppError } from "../errors.js";

/**
 * Server-side Cloudinary client. The API secret is read from the environment, used to SIGN requests
 * inside the SDK, and is never returned to the browser or written to logs.
 * Browsers never talk to Cloudinary directly: files go browser -> this server -> Cloudinary.
 */
let sdkPromise;

export function isCloudinaryConfigured() {
  return Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
}

export function getCloudName() {
  return process.env.CLOUDINARY_CLOUD_NAME || null;
}

function scrub(text) {
  let out = String(text ?? "");
  for (const secret of [process.env.CLOUDINARY_API_SECRET, process.env.CLOUDINARY_API_KEY]) if (secret) out = out.split(secret).join("***");
  return out.slice(0, 300);
}

function mapError(error) {
  const code = Number(error?.http_code || error?.status || 0);
  const message = scrub(error?.message || "Cloudinary request failed");
  if (code === 401 || code === 403 || /invalid (api|signature)|api key|unauthor/i.test(message)) {
    return new AppError("Cloudinary rejected the credentials. Check CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET", { status: 502, code: "CLOUDINARY_AUTH" });
  }
  if (code === 420 || code === 429) return new AppError("Cloudinary rate limit reached. Try again in a minute", { status: 503, code: "CLOUDINARY_RATE_LIMIT" });
  if (code === 400 || code === 413) return new AppError(`Cloudinary rejected the file: ${message}`, { status: 400, code: "CLOUDINARY_REJECTED" });
  if (/timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND/i.test(`${error?.code} ${message}`)) return new AppError("Could not reach Cloudinary. Try again", { status: 504, code: "CLOUDINARY_UNREACHABLE" });
  return new AppError("Cloudinary could not complete the request", { status: 502, code: "CLOUDINARY_ERROR" });
}

async function getSdk() {
  if (!isCloudinaryConfigured()) {
    throw new AppError("Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET", { status: 503, code: "MEDIA_NOT_CONFIGURED" });
  }
  sdkPromise ??= (async () => {
    // The SDK decides http/https and the endpoint when it is first loaded, so the URL is prepared first.
    // CLOUDINARY_UPLOAD_PREFIX is only for private endpoints and local test servers.
    if (!process.env.CLOUDINARY_URL) {
      const prefix = process.env.CLOUDINARY_UPLOAD_PREFIX ? `?upload_prefix=${encodeURIComponent(process.env.CLOUDINARY_UPLOAD_PREFIX)}` : "";
      process.env.CLOUDINARY_URL = `cloudinary://${process.env.CLOUDINARY_API_KEY}:${process.env.CLOUDINARY_API_SECRET}@${process.env.CLOUDINARY_CLOUD_NAME}${prefix}`;
    }
    const { v2 } = await import("cloudinary");
    v2.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
    return v2;
  })();
  return sdkPromise;
}

/** @returns {Promise<{public_id, secure_url, resource_type, format, bytes, version}>} */
export async function uploadBuffer(buffer, options) {
  const sdk = await getSdk();
  return new Promise((resolve, reject) => {
    const stream = sdk.uploader.upload_stream({ ...options, timeout: 120_000 }, (error, result) => (error ? reject(mapError(error)) : resolve(result)));
    stream.on("error", (error) => reject(mapError(error)));
    stream.end(buffer);
  });
}

/** @returns {Promise<"ok"|"not found">} */
export async function destroyAsset(publicId, resourceType) {
  const sdk = await getSdk();
  try {
    const result = await sdk.uploader.destroy(publicId, { resource_type: resourceType, type: "upload", invalidate: true, timeout: 60_000 });
    return result?.result;
  } catch (error) {
    throw mapError(error);
  }
}
