/**
 * Minimal fake Cloudinary API for tests. It checks the request signature exactly like Cloudinary does,
 * so a wrong API secret fails here too. Control it with POST /__mode and read it with GET /__state.
 */
import http from "node:http";
import { createHash } from "node:crypto";

export function startCloudinaryMock({ port = 4011, apiKey, apiSecret, cloudName }) {
  const state = { mode: "ok", uploads: [], destroys: [] };

  const parseMultipart = (buffer, contentType) => {
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType)?.[1] ?? /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType)?.[2];
    const fields = {};
    let fileSize = 0;
    const delimiter = Buffer.from(`--${boundary}`);
    let start = buffer.indexOf(delimiter);
    while (start !== -1) {
      const next = buffer.indexOf(delimiter, start + delimiter.length);
      if (next === -1) break;
      const part = buffer.subarray(start + delimiter.length + 2, next - 2);
      const headerEnd = part.indexOf("\r\n\r\n");
      const headers = part.subarray(0, headerEnd).toString();
      const body = part.subarray(headerEnd + 4);
      const name = /name="([^"]+)"/.exec(headers)?.[1];
      if (/filename=/.test(headers)) fileSize = body.length;
      else if (name) fields[name] = body.toString();
      start = next;
    }
    return { fields, fileSize };
  };

  const sign = (fields) => {
    const toSign = Object.keys(fields).filter((k) => !["file", "cloud_name", "resource_type", "api_key", "signature"].includes(k)).sort().map((k) => `${k}=${fields[k]}`).join("&");
    return createHash("sha1").update(toSign + apiSecret).digest("hex");
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const send = (status, data) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(data));
      };
      const url = new URL(req.url, `http://localhost:${port}`);

      if (url.pathname === "/__mode") return send(200, (state.mode = JSON.parse(body.toString() || "{}").mode || "ok") && { mode: state.mode });
      if (url.pathname === "/__state") return send(200, state);
      if (url.pathname === "/__reset") { state.mode = "ok"; state.uploads = []; state.destroys = []; return send(200, { ok: true }); }

      const match = /^\/v1_1\/([^/]+)\/([^/]+)\/(upload|destroy)$/.exec(url.pathname);
      if (!match || req.method !== "POST") return send(404, { error: { message: "Not found" } });
      const [, cloud, resourceType, action] = match;
      const { fields, fileSize } = parseMultipart(body, req.headers["content-type"] || "");

      if (cloud !== cloudName) return send(401, { error: { message: "Invalid cloud_name" } });
      if (fields.api_key !== apiKey || fields.signature !== sign(fields) || state.mode === "unauthorized") return send(401, { error: { message: "Invalid Signature" } });
      if (state.mode === "fail500") return send(500, { error: { message: "Internal error" } });
      if (state.mode === "rate") return send(420, { error: { message: "Rate limit exceeded" } });

      if (action === "upload") {
        if (state.mode === "reject") return send(400, { error: { message: "File format not allowed" } });
        const format = fields.public_id.includes(".") ? fields.public_id.split(".").pop() : { image: "jpg", video: "mp4" }[resourceType];
        state.uploads.push({ resourceType, publicId: fields.public_id, bytes: fileSize, fields: Object.keys(fields) });
        return send(200, {
          public_id: fields.public_id, version: 1700000000, format, resource_type: resourceType, type: "upload", bytes: fileSize,
          secure_url: `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/v1700000000/${fields.public_id}${resourceType === "raw" ? "" : `.${format}`}`,
          created_at: new Date().toISOString(),
        });
      }
      state.destroys.push({ resourceType, publicId: fields.public_id });
      if (state.mode === "destroy_fail") return send(500, { error: { message: "boom" } });
      return send(200, { result: state.mode === "destroy_notfound" ? "not found" : "ok" });
    });
  });

  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, state, close: () => new Promise((r) => server.close(r)) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.CLOUDINARY_MOCK_PORT) || 4011;
  await startCloudinaryMock({ port, apiKey: process.env.CLOUDINARY_API_KEY, apiSecret: process.env.CLOUDINARY_API_SECRET, cloudName: process.env.CLOUDINARY_CLOUD_NAME });
  console.log(`cloudinary mock on ${port}`);
}
