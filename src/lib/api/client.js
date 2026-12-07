/** Browser-side fetch wrapper. Sends cookies, parses JSON and turns failures into ApiError. */
export class ApiError extends Error {
  constructor(message, { status, code, fields, retryAfter } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.retryAfter = retryAfter;
  }
}

export async function apiFetch(url, { method = "GET", body, signal } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      signal,
      credentials: "same-origin",
      cache: "no-store",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("Network error. Check your connection and try again.", { status: 0, code: "NETWORK" });
  }

  const data = await response.json().catch(() => ({}));

  // Session ended (expired, revoked or signed out elsewhere): go back to the login page.
  if (response.status === 401 && !url.startsWith("/api/auth/login") && typeof window !== "undefined") {
    window.location.assign("/login?reason=expired");
    throw new ApiError("Session expired", { status: 401, code: "SESSION_EXPIRED" });
  }

  if (!response.ok) {
    throw new ApiError(data.error || "Request failed", { status: response.status, code: data.code, fields: data.fields, retryAfter: data.retryAfter });
  }
  return data;
}

/** multipart upload with progress (fetch cannot report upload progress). */
export function apiUpload(url, formData, { onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new ApiError("Network error. Check your connection and try again.", { status: 0, code: "NETWORK" }));
    xhr.onload = () => {
      const data = xhr.response || {};
      if (xhr.status === 401 && typeof window !== "undefined") {
        window.location.assign("/login?reason=expired");
        return reject(new ApiError("Session expired", { status: 401, code: "SESSION_EXPIRED" }));
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
      reject(new ApiError(data.error || (xhr.status === 413 ? "File is too large" : "Upload failed"), { status: xhr.status, code: data.code, fields: data.fields, retryAfter: data.retryAfter }));
    };
    xhr.send(formData);
  });
}

export const qs = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};
