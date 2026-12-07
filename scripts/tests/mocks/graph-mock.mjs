/**
 * Fake Meta Graph API for tests. Special recipient numbers trigger specific Meta errors:
 *   ...9001 not in allowed list (131030)   ...9002 undeliverable (131026)   ...9003 outside 24h window (131047)
 *   ...9004 template missing (132001)      ...9005 token expired mid-request (190)   ...9006 slow (times out)
 *   ...9007 rate limited (429, code 130429)  ...9008 server error (500, code 1)
 *   ...9009 gateway error: 502 with an EMPTY body (outcome unknown)
 *   ...9011 message ACCEPTED, then the connection is dropped before the answer (outcome unknown, but it was sent)
 *   ...9012 rate limited (130429) on the first two requests for that number, accepted afterwards
 *   ...9013 billing problem (131042): affects the whole account
 * GET /{phone-id}?fields=... answers messaging limit / throughput / quality like Meta does.
 */
import http from "node:http";
import { createHmac } from "node:crypto";

export function startGraphMock({ port = 4010, token, appSecret, phoneId, wabaId, appId }) {
  let tplCounter = 0; // template ids stay unique across resets, like real Meta ids
  const state = { mode: "ok", requests: [], counter: 0, media: [], created: [], statuses: {}, uploads: [], hits: {}, accepted: [] };

  const parseMultipart = (buffer, contentType) => {
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/.exec(contentType);
    const b = boundary?.[1] ?? boundary?.[2];
    const fields = {};
    let file = null;
    const delim = Buffer.from(`--${b}`);
    let start = buffer.indexOf(delim);
    while (start !== -1) {
      const next = buffer.indexOf(delim, start + delim.length);
      if (next === -1) break;
      const part = buffer.subarray(start + delim.length + 2, next - 2);
      const end = part.indexOf("\r\n\r\n");
      const head = part.subarray(0, end).toString();
      const body = part.subarray(end + 4);
      const name = /name="([^"]+)"/.exec(head)?.[1];
      if (/filename=/.test(head)) file = { name: /filename="([^"]*)"/.exec(head)?.[1], bytes: body.length, type: /Content-Type: ([^\r\n]+)/i.exec(head)?.[1] };
      else if (name) fields[name] = body.toString();
      start = next;
    }
    return { fields, file };
  };

  const err = (res, status, code, message, extra = {}) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message, type: "OAuthException", code, fbtrace_id: "TRACE123", ...extra } }));
  };
  const ok = (res, data, status = 200) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const raw = Buffer.concat(chunks);
      const url = new URL(req.url, `http://localhost:${port}`);
      const path = url.pathname;

      if (path === "/__mode") return ok(res, { mode: (state.mode = JSON.parse(raw.toString() || "{}").mode || "ok") });
      if (path === "/__state") return ok(res, state);
      if (path === "/__statuses") { Object.assign(state.statuses, JSON.parse(raw.toString() || "{}")); return ok(res, { ok: true }); }
      if (path === "/__reset") { Object.assign(state, { mode: "ok", requests: [], counter: 0, media: [], created: [], statuses: {}, uploads: [], hits: {}, accepted: [] }); return ok(res, { ok: true }); }

      const m = /^\/(v\d+\.\d+)\/(.+)$/.exec(path);
      if (!m) return err(res, 404, 100, "Unknown path");
      const [, version, rest] = m;
      const auth = req.headers.authorization || "";
      const entry = { method: req.method, version, path: rest, query: Object.fromEntries(url.searchParams), auth: auth ? "present" : "missing", tokenOk: auth === `Bearer ${token}` || auth === `OAuth ${token}` };
      if (url.searchParams.get("access_token")) entry.tokenInUrl = true;

      let jsonBody = null;
      let multipart = null;
      if (raw.length) {
        if ((req.headers["content-type"] || "").includes("json")) jsonBody = JSON.parse(raw.toString());
        else if ((req.headers["content-type"] || "").includes("multipart")) multipart = parseMultipart(raw, req.headers["content-type"]);
      }
      entry.json = jsonBody;
      entry.multipart = multipart;
      state.requests.push(entry);

      if (state.mode === "down") return err(res, 503, 2, "Service temporarily unavailable");
      if (!entry.tokenOk) return err(res, 401, 190, "Invalid OAuth access token - Cannot parse access token");
      const proof = url.searchParams.get("appsecret_proof");
      if (proof && proof !== createHmac("sha256", appSecret).update(token).digest("hex")) return err(res, 400, 190, "Invalid appsecret_proof provided in the API argument");

      if (req.method === "GET" && rest === phoneId && ["whatsapp_business_manager_messaging_limit", "throughput", "quality_rating"].includes(url.searchParams.get("fields"))) {
        const f = url.searchParams.get("fields");
        const body = { id: phoneId };
        if (f === "whatsapp_business_manager_messaging_limit") body[f] = state.limitTier || "TIER_1K";
        else if (f === "throughput") body.throughput = { level: "STANDARD" };
        else if (f === "quality_rating") body.quality_rating = "GREEN";
        return ok(res, body);
      }
      if (req.method === "GET" && rest === phoneId) return ok(res, { id: phoneId, verified_name: "Test Business", display_phone_number: "+1 555-010-0100", quality_rating: "GREEN", code_verification_status: "VERIFIED", platform_type: "CLOUD_API" });
      if (req.method === "GET" && rest === wabaId) return ok(res, { id: wabaId, name: "Test WABA", currency: "INR", timezone_id: "1" });
      if (req.method === "GET" && rest === `${wabaId}/phone_numbers`) return ok(res, { data: state.mode === "foreign_phone" ? [{ id: "999999" }] : [{ id: phoneId }] });
      if (rest === `${wabaId}/subscribed_apps`) {
        if (req.method === "POST") return ok(res, { success: true });
        return ok(res, { data: state.mode === "nosub" ? [] : [{ whatsapp_business_api_data: { id: appId, name: "Test App" } }] });
      }
      if (req.method === "GET" && rest === `${wabaId}/message_templates`) {
        const first = !url.searchParams.get("after");
        const all = [
          { id: "t1", name: "welcome_offer", language: "en", status: "APPROVED", category: "MARKETING", parameter_format: "POSITIONAL", components: [{ type: "BODY", text: "Hi {{1}}, enjoy {{2}} off" }, { type: "FOOTER", text: "Reply STOP to opt out" }] },
          { id: "t2", name: "order_update", language: "en_US", status: "APPROVED", category: "UTILITY", parameter_format: "NAMED", components: [{ type: "BODY", text: "Hi {{first_name}}, order {{order_id}} shipped", example: {} }] },
          { id: "t3", name: "old_promo", language: "en", status: "REJECTED", category: "MARKETING", rejected_reason: "INVALID_FORMAT", components: [{ type: "BODY", text: "Buy now" }] },
          { id: "t4", name: "bad Name!", language: "en", status: "APPROVED", category: "MARKETING", components: [] },
        ];
        const gone = state.mode === "templates_removed";
        const list = gone ? all.filter((t) => t.id !== "t3") : all;
        const page = first ? list.slice(0, 2) : list.slice(2);
        return ok(res, { data: page, paging: first ? { cursors: { after: "CURSOR2" }, next: `http://localhost:${port}/next` } : { cursors: { after: "END" } } });
      }
      if (req.method === "POST" && rest === `${wabaId}/message_templates`) {
        const b = jsonBody || {};
        if (state.mode === "tpl_exists") return err(res, 400, 100, "Invalid parameter", { error_subcode: 2388023, error_user_title: "Content in this language already exists", error_user_msg: "English content already exists for this template name. Choose another name." });
        if (state.mode === "tpl_content") return err(res, 400, 100, "Invalid parameter", { error_subcode: 2388299, error_user_title: "Invalid body", error_user_msg: "Variables can't be at the start or end of the template." });
        if (state.mode === "tpl_noid") return ok(res, { status: "PENDING" });
        if (!b.name || !b.language || !b.category || !Array.isArray(b.components) || !b.components.some((c) => c.type === "BODY")) return err(res, 400, 100, "Invalid parameter");
        const header = b.components.find((c) => c.type === "HEADER");
        if (header && header.format !== "TEXT" && !header.example?.header_handle?.[0]) return err(res, 400, 100, "Invalid parameter", { error_user_msg: "Header example is required" });
        tplCounter += 1;
        const id = `9900${tplCounter}`;
        state.created.push({ id, ...b });
        // Meta may answer APPROVED instantly for some utility templates; the app must still store "pending" until a sync says so.
        return ok(res, { id, status: state.mode === "tpl_instant_approved" ? "APPROVED" : "PENDING", category: state.mode === "tpl_recategorised" ? "UTILITY" : b.category });
      }
      if (req.method === "POST" && rest === `${appId}/uploads`) {
        state.counter += 1;
        state.uploads.push({ stage: "session", query: entry.query });
        return ok(res, { id: `upload:MOCKSESSION${state.counter}` });
      }
      if (req.method === "POST" && rest.startsWith("upload:")) {
        const okAuth = (req.headers.authorization || "") === `OAuth ${token}`;
        if (!okAuth) return err(res, 401, 190, "Invalid OAuth access token");
        state.uploads.push({ stage: "bytes", bytes: raw.length, offset: req.headers.file_offset });
        return ok(res, { h: `4::MOCKHANDLE${raw.length}` });
      }
      if (req.method === "GET" && state.statuses[rest]) return ok(res, { id: rest, name: state.statuses[rest].name, status: state.statuses[rest].status, category: "MARKETING", language: "en", rejected_reason: state.statuses[rest].reason || "NONE", components: state.statuses[rest].components });
      if (req.method === "POST" && rest === `${phoneId}/media`) {
        if (!multipart?.file || multipart.fields.messaging_product !== "whatsapp" || !multipart.fields.type) return err(res, 400, 100, "Invalid parameter", { error_subcode: 2494002 });
        state.counter += 1;
        state.media.push({ id: `MEDIA${state.counter}`, type: multipart.fields.type, bytes: multipart.file.bytes, name: multipart.file.name });
        return ok(res, { id: `MEDIA${state.counter}` });
      }
      if (req.method === "POST" && rest === `${phoneId}/messages`) {
        const body = jsonBody || {};
        if (body.messaging_product !== "whatsapp" || !body.to || !body.type) return err(res, 400, 100, "Invalid parameter");
        const tail = String(body.to).slice(-4);
        if (tail === "9001") return err(res, 400, 131030, "Recipient phone number not in allowed list");
        if (tail === "9002") return err(res, 400, 131026, "Message undeliverable");
        if (tail === "9003") return err(res, 400, 131047, "Re-engagement message");
        if (tail === "9004" || body.template?.name === "missing_tpl") return err(res, 404, 132001, "Template name does not exist in the translation");
        if (tail === "9005") return err(res, 401, 190, "Error validating access token: Session has expired");
        if (tail === "9006") return setTimeout(() => ok(res, { messages: [{ id: "wamid.LATE" }] }), 3000);
        if (tail === "9007") { res.setHeader("Retry-After", "0"); return err(res, 429, 130429, "Rate limit hit"); }
        if (tail === "9008") return err(res, 500, 1, "An unknown error occurred");
        if (tail === "9009") { res.writeHead(502); return res.end(); }
        if (tail === "9013") return err(res, 400, 131042, "Business eligibility payment issue");
        if (tail === "9012") { state.hits[body.to] = (state.hits[body.to] || 0) + 1; if (state.hits[body.to] <= 2) { res.setHeader("Retry-After", "0"); return err(res, 429, 130429, "Rate limit hit"); } }
        state.counter += 1;
        const wamid = `wamid.MOCK${state.counter}`;
        state.accepted.push({ to: body.to, id: wamid, callback: body.biz_opaque_callback_data });
        if (tail === "9011") { req.socket.destroy(); return; }
        return ok(res, { messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id: wamid }] });
      }
      return err(res, 400, 100, `Unsupported get request. Object with ID '${rest}' does not exist`, { error_subcode: 33 });
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, state, close: () => new Promise((r) => server.close(r)) })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.GRAPH_MOCK_PORT) || 4010;
  await startGraphMock({ port, token: process.env.MOCK_WA_TOKEN, appSecret: process.env.MOCK_WA_APP_SECRET, phoneId: process.env.MOCK_WA_PHONE_ID, wabaId: process.env.MOCK_WA_WABA_ID, appId: process.env.MOCK_WA_APP_ID });
  console.log(`graph mock on ${port}`);
}
