/**
 * Phase 7: WhatsApp Cloud API integration, tested against a fake Meta Graph API (mocks/graph-mock.mjs).
 * Covers settings (encrypted), connection test, templates, text/template/media sends, errors, webhook and consent.
 */
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { ActivityLog, AppSetting, Campaign, CampaignRecipient, Contact, ContactGroup, LoginAttempt, Media, MessageLog, MessageTemplate, Unsubscribe, WebhookEvent } from "../../src/models/index.js";
import { buildTemplateComponents, cleanParam } from "../../src/services/whatsapp/sendTemplate.js";
import { mapGraphError } from "../../src/services/whatsapp/errors.js";
import { validateForWhatsApp } from "../../src/services/whatsapp/uploadMedia.js";
import { loadCredentials } from "../../src/services/whatsapp/credentials.js";
import { graphRequest } from "../../src/services/whatsapp/whatsappClient.js";
import { sendMediaToContact } from "../../src/services/whatsapp/sendService.js";
import { createCampaign } from "../../src/services/campaignService.js";
import { req, login, ensureTestAdmin, BASE } from "./helpers.mjs";

const GRAPH = process.env.WHATSAPP_GRAPH_BASE_URL;
const TOKEN = process.env.MOCK_WA_TOKEN;
const APP_SECRET = process.env.MOCK_WA_APP_SECRET;
const PHONE_ID = process.env.MOCK_WA_PHONE_ID;
const WABA_ID = process.env.MOCK_WA_WABA_ID;
const APP_ID = process.env.MOCK_WA_APP_ID;
const VERIFY = "verify_token_for_tests_123";
let cookie;
const api = (path, opts = {}) => req(path, { cookie, ...opts });
const put = (body) => api("/api/whatsapp/settings", { method: "PUT", body });
const mock = (path, body) => fetch(`${GRAPH}${path}`, { method: "POST", body: JSON.stringify(body || {}) }).then((r) => r.json());
const mockState = () => fetch(`${GRAPH}/__state`).then((r) => r.json());
const sign = (raw, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
async function webhook(payload, { signature, raw } = {}) {
  const body = raw ?? JSON.stringify(payload);
  const res = await fetch(`${BASE}/api/webhooks/whatsapp`, { method: "POST", headers: { "Content-Type": "application/json", ...(signature !== null ? { "X-Hub-Signature-256": signature ?? sign(body) } : {}) }, body });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}
const wrap = (value, field = "messages") => ({ object: "whatsapp_business_account", entry: [{ id: WABA_ID, changes: [{ field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: PHONE_ID }, ...value } }] }] });
const statusEvent = (id, status, extra = {}) => wrap({ statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: "919000000000", ...extra }] });
let phoneCounter = 0;
async function makeContact(extra = {}) {
  phoneCounter += 1;
  return Contact.create({ name: `WA Tester ${phoneCounter}`, countryCode: "91", phoneNumber: `9199000${String(10000 + phoneCounter)}`, city: "Delhi", whatsappOptIn: true, optInSource: "manual", optInAt: new Date(), ...extra });
}
const optedWindow = (extra = {}) => makeContact({ lastInboundAt: new Date(), ...extra });

before(async () => {
  await ensureTestAdmin();
  await Promise.all([Contact, ContactGroup, Campaign, CampaignRecipient, MessageLog, MessageTemplate, Media, Unsubscribe, WebhookEvent, ActivityLog, AppSetting, LoginAttempt].map((M) => M.deleteMany({})));
  assert.ok(GRAPH && TOKEN && APP_SECRET && PHONE_ID && WABA_ID, "mock env vars missing");
  await mock("/__reset");
  ({ cookie } = await login());
});
beforeEach(() => LoginAttempt.deleteMany({})); // test sends are rate limited, so every test starts with a clean counter
after(() => disconnectDB());

// ---------------------------------------------------------------------------
test("unit: Meta error mapping", () => {
  assert.equal(mapGraphError(401, { code: 190 }).category, "auth");
  assert.equal(mapGraphError(400, { code: 131030 }).category, "recipient");
  assert.equal(mapGraphError(400, { code: 131047 }).category, "window");
  assert.equal(mapGraphError(404, { code: 132001 }).category, "template");
  assert.equal(mapGraphError(429, { code: 130429 }).retryable, true);
  assert.equal(mapGraphError(400, { code: 100, error_subcode: 33 }).category, "parameter");
  assert.equal(mapGraphError(500, {}).category, "server");
  assert.equal(mapGraphError(418, { code: 99999 }).category, "unknown");
  assert.equal(mapGraphError(400, { code: 131052 }).category, "media");
  assert.equal(mapGraphError(400, { code: 200 }).category, "permission");
});

test("unit: template components (positional, named, header media, url and copy-code buttons, cleaning)", () => {
  assert.equal(cleanParam("a\nb\t c    d"), "a b  c   d");
  assert.throws(() => cleanParam("  "), /empty/);
  const pos = { parameterFormat: "POSITIONAL", components: [{ type: "BODY", text: "Hi {{1}}" }] };
  assert.deepEqual(buildTemplateComponents(pos, { body: [{ name: "1", value: "Asha" }] }), [{ type: "body", parameters: [{ type: "text", text: "Asha" }] }]);
  const named = { parameterFormat: "NAMED", components: [{ type: "BODY", text: "Hi {{first_name}}" }] };
  assert.deepEqual(buildTemplateComponents(named, { body: [{ name: "first_name", value: "Asha" }] })[0].parameters[0], { type: "text", text: "Asha", parameter_name: "first_name" });
  const media = { components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hi" }, { type: "BUTTONS", buttons: [{ type: "URL", url: "https://x.co/{{1}}" }, { type: "COPY_CODE" }] }] };
  assert.throws(() => buildTemplateComponents(media, {}), /image header/);
  assert.throws(() => buildTemplateComponents(media, {}, { headerMedia: { type: "video", id: "1" } }), /needs a image/);
  assert.throws(() => buildTemplateComponents(media, { buttons: [{ index: 0, params: [{ name: "1", value: "x" }] }] }, { headerMedia: { type: "image", id: "M1" } }), /copy-code/);
  const c = buildTemplateComponents(media, { buttons: [{ index: 0, params: [{ name: "1", value: "abc" }] }] }, { headerMedia: { type: "image", id: "M1" }, couponCode: "SAVE10" });
  assert.deepEqual(c[0], { type: "header", parameters: [{ type: "image", image: { id: "M1" } }] });
  assert.deepEqual(c[1], { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "abc" }] });
  assert.deepEqual(c[2], { type: "button", sub_type: "copy_code", index: "1", parameters: [{ type: "coupon_code", coupon_code: "SAVE10" }] });
});

test("unit: WhatsApp media rules (types and size limits)", () => {
  const MB = 1024 * 1024;
  assert.equal(validateForWhatsApp({ mimeType: "image/jpeg", bytes: 5 * MB }).type, "image");
  assert.throws(() => validateForWhatsApp({ mimeType: "image/jpeg", bytes: 5 * MB + 1 }), /up to 5 MB/);
  assert.throws(() => validateForWhatsApp({ mimeType: "video/mp4", bytes: 17 * MB }), /up to 16 MB/);
  assert.equal(validateForWhatsApp({ mimeType: "application/pdf", bytes: 99 * MB }).type, "document");
  assert.equal(validateForWhatsApp({ mimeType: "image/webp", bytes: 50 * 1024 }).type, "sticker");
  assert.throws(() => validateForWhatsApp({ mimeType: "image/webp", bytes: 200 * 1024 }), /KB/);
  assert.throws(() => validateForWhatsApp({ mimeType: "image/svg+xml", bytes: 10 }), /does not support/);
});

// ---------------------------------------------------------------------------
test("every WhatsApp endpoint needs a session; only the webhook is public", async () => {
  for (const [method, path] of [["GET", "/api/whatsapp/settings"], ["PUT", "/api/whatsapp/settings"], ["POST", "/api/whatsapp/settings/verify-token"], ["POST", "/api/whatsapp/connection"], ["POST", "/api/whatsapp/subscribe"], ["POST", "/api/whatsapp/test-message"], ["GET", "/api/templates"], ["POST", "/api/templates/sync"]]) {
    assert.equal((await req(path, { method, body: method === "GET" ? undefined : {} })).status, 401, `${method} ${path}`);
  }
  assert.equal((await fetch(`${BASE}/api/webhooks/whatsapp?hub.mode=subscribe`)).status, 403, "webhook is reachable without a session but refuses bad handshakes");
});

test("settings: validation, encrypted storage, secrets never returned", async () => {
  const empty = (await api("/api/whatsapp/settings")).json.settings;
  assert.equal(empty.configured, false);
  assert.equal(empty.accessToken.isSet, false);
  assert.match(empty.apiVersion, /^v\d+\.\d+$/);

  const bad = await put({ phoneNumberId: "abc", businessAccountId: "12", apiVersion: "latest", accessToken: "short", appSecret: "no spaces allowed!", webhookVerifyToken: "x" });
  assert.equal(bad.status, 400);
  for (const f of ["phoneNumberId", "businessAccountId", "apiVersion", "accessToken", "appSecret", "webhookVerifyToken"]) assert.ok(bad.json.details[f], `error for ${f}`);
  assert.equal((await put({ accessToken: "has a space in the middle of the token value" })).status, 400);
  assert.equal((await api("/api/whatsapp/settings", { method: "PUT", raw: "{nope", headers: { "Content-Type": "application/json" } })).status, 400);

  const saved = await put({ appId: APP_ID, businessAccountId: WABA_ID, phoneNumberId: PHONE_ID, apiVersion: "v25.0", accessToken: TOKEN, appSecret: APP_SECRET, webhookVerifyToken: VERIFY });
  assert.equal(saved.status, 200);
  const s = saved.json.settings;
  assert.equal(s.configured, true);
  assert.equal(s.webhookReady, true);
  assert.deepEqual(s.accessToken, { isSet: true, last4: TOKEN.slice(-4) });
  for (const secret of [TOKEN, APP_SECRET, VERIFY]) {
    assert.ok(!saved.text.includes(secret), "PUT response has no secrets");
    assert.ok(!(await api("/api/whatsapp/settings")).text.includes(secret), "GET response has no secrets");
  }
  assert.match(s.webhookCallbackUrl, /\/api\/webhooks\/whatsapp$/);

  const dump = JSON.stringify(await AppSetting.find({}).select("+secret").lean());
  for (const secret of [TOKEN, APP_SECRET, VERIFY]) assert.ok(!dump.includes(secret), "database holds only ciphertext");
  const doc = await AppSetting.findOne({ key: "whatsapp.access_token" }).select("+secret").lean();
  assert.ok(doc.secret.ciphertext && doc.secret.iv && doc.secret.authTag);
  assert.equal(doc.value, undefined);

  const partial = await put({ apiVersion: "v26.0" });
  assert.equal(partial.json.settings.apiVersion, "v26.0");
  assert.equal(partial.json.settings.accessToken.isSet, true, "omitted token is kept");
  await put({ apiVersion: "v25.0" });
  assert.ok(await ActivityLog.exists({ action: "whatsapp.settings_updated" }));
  assert.ok(!JSON.stringify(await ActivityLog.find({ action: "whatsapp.settings_updated" }).lean()).includes(TOKEN));
});

test("verify token generation: shown once, stored encrypted", async () => {
  const res = await api("/api/whatsapp/settings/verify-token", { method: "POST", body: {} });
  assert.equal(res.status, 201);
  const generated = res.json.webhookVerifyToken;
  assert.ok(generated.length >= 30);
  assert.ok(!JSON.stringify(res.json.settings).includes(generated));
  assert.ok(!(await api("/api/whatsapp/settings")).text.includes(generated));
  assert.ok(!JSON.stringify(await AppSetting.find({}).select("+secret").lean()).includes(generated));
  const handshake = await fetch(`${BASE}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${generated}&hub.challenge=555`);
  assert.equal(handshake.status, 200);
  await put({ webhookVerifyToken: VERIFY });
});

test("connection test: success, and clear messages for each kind of failure", async () => {
  await mock("/__reset");
  const ok = await api("/api/whatsapp/connection", { method: "POST", body: {} });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.deepEqual(ok.json.steps.map((s) => s.name), ["access_token", "phone_number", "business_account", "phone_in_account", "webhook_subscription"]);
  assert.equal(ok.json.phone.displayPhoneNumber, "+1 555-010-0100");
  assert.ok(!ok.text.includes(TOKEN));
  const reqs = (await mockState()).requests;
  assert.ok(reqs.every((r) => r.tokenOk && !r.tokenInUrl), "token only in the Authorization header, never in the URL");
  assert.ok(reqs.every((r) => r.query.appsecret_proof), "appsecret_proof sent");
  assert.ok(reqs.every((r) => r.version === "v25.0"));
  assert.equal((await api("/api/whatsapp/settings")).json.settings.lastCheck.ok, true, "last result is remembered");

  await mock("/__mode", { mode: "nosub" });
  const nosub = (await api("/api/whatsapp/connection", { method: "POST", body: {} })).json;
  assert.equal(nosub.ok, true, "missing webhook subscription is a warning, not a failure");
  assert.equal(nosub.steps.find((s) => s.name === "webhook_subscription").ok, false);
  assert.equal((await api("/api/whatsapp/subscribe", { method: "POST", body: {} })).json.success, true);

  await mock("/__mode", { mode: "foreign_phone" });
  const foreign = (await api("/api/whatsapp/connection", { method: "POST", body: {} })).json;
  assert.equal(foreign.ok, false);
  assert.match(foreign.steps.find((s) => s.name === "phone_in_account").message, /not part of/);

  await mock("/__reset");
  await put({ phoneNumberId: "999000111222" });
  const wrongPhone = (await api("/api/whatsapp/connection", { method: "POST", body: {} })).json;
  assert.equal(wrongPhone.ok, false);
  assert.match(wrongPhone.steps.find((s) => s.name === "phone_number").message, /Phone Number ID or Business Account ID is wrong/);
  await put({ phoneNumberId: PHONE_ID });

  await put({ accessToken: "EAAexpiredtokenexpiredtoken123456" });
  const badToken = await api("/api/whatsapp/connection", { method: "POST", body: {} });
  assert.equal(badToken.json.ok, false);
  assert.match(badToken.json.steps[0].message, /invalid or has expired/);
  assert.ok(!badToken.text.includes("EAAexpiredtoken"), "even a wrong token is never echoed");
  await put({ accessToken: TOKEN });

  await mock("/__mode", { mode: "down" });
  const before = (await mockState()).requests.length;
  const down = (await api("/api/whatsapp/connection", { method: "POST", body: {} })).json;
  assert.equal(down.ok, false);
  assert.ok((await mockState()).requests.length - before >= 3, "GET requests are retried on temporary errors");
  await mock("/__reset");

  await put({ clear: ["accessToken"] });
  const missing = await api("/api/whatsapp/connection", { method: "POST", body: {} });
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /Access Token/);
  await put({ accessToken: TOKEN });
});

test("templates: sync with pagination, status mapping, idempotent, removed templates disabled", async () => {
  await mock("/__reset");
  const first = await api("/api/templates/sync", { method: "POST", body: {} });
  assert.equal(first.status, 200);
  assert.deepEqual([first.json.fetched, first.json.created, first.json.disabled], [4, 3, 0], "4 fetched over 2 pages; the invalid name is skipped");
  const list = (await api("/api/templates?limit=50")).json;
  assert.equal(list.pagination.total, 3);
  const by = Object.fromEntries(list.items.map((t) => [t.metaTemplateName, t]));
  assert.equal(by.welcome_offer.status, "approved");
  assert.equal(by.welcome_offer.category, "MARKETING");
  assert.equal(by.order_update.parameterFormat, "NAMED");
  assert.equal(by.order_update.language, "en_US");
  assert.equal(by.old_promo.status, "rejected");
  assert.equal(by.old_promo.rejectedReason, "INVALID_FORMAT");
  assert.equal((await api("/api/templates/sync", { method: "POST", body: {} })).json.created, 0, "second sync creates nothing");
  assert.equal((await api("/api/templates?status=approved")).json.pagination.total, 2);
  assert.equal((await api("/api/templates?search=order")).json.pagination.total, 1);
  await mock("/__mode", { mode: "templates_removed" });
  assert.equal((await api("/api/templates/sync", { method: "POST", body: {} })).json.disabled, 1);
  assert.equal((await MessageTemplate.findOne({ metaTemplateName: "old_promo" })).status, "disabled");
  await mock("/__reset");
  await api("/api/templates/sync", { method: "POST", body: {} });
});

// ---------------------------------------------------------------------------
test("test message: only consented contacts, and only inside the rules", async () => {
  await mock("/__reset");
  const send = (body) => api("/api/whatsapp/test-message", { method: "POST", body });
  const noConsent = await makeContact({ whatsappOptIn: false, optInSource: undefined, optInAt: null });
  const r1 = await send({ contactId: String(noConsent._id), mode: "text", text: "Hi" });
  assert.equal(r1.status, 409);
  assert.match(r1.json.error, /not opted in/);
  const out = await optedWindow();
  await Contact.updateOne({ _id: out._id }, { $set: { optOutAt: new Date(), whatsappOptIn: false } });
  assert.equal((await send({ contactId: String(out._id), mode: "text", text: "Hi" })).status, 409);
  const supp = await optedWindow();
  await Unsubscribe.create({ phoneNumber: supp.phoneNumber, source: "manual" });
  assert.match((await send({ contactId: String(supp._id), mode: "text", text: "Hi" })).json.error, /suppression list/);
  const blocked = await optedWindow({ status: "blocked" });
  assert.equal((await send({ contactId: String(blocked._id), mode: "text", text: "Hi" })).status, 409);
  assert.equal((await send({ contactId: "bad", mode: "text", text: "x" })).status, 400);
  assert.equal((await send({ contactId: String(out._id), mode: "carrier-pigeon" })).status, 400);
  assert.equal((await send({ contactId: "64b000000000000000000009", mode: "text", text: "x" })).status, 404);
  assert.equal((await mockState()).requests.filter((r) => r.method === "POST").length, 0, "nothing reached Meta for ineligible contacts");
});

test("text message: 24-hour window, accepted is not delivered", async () => {
  await mock("/__reset");
  const send = (c, text = "Hello from tests") => api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(c._id), mode: "text", text } });
  const cold = await makeContact();
  const outside = await send(cold);
  assert.equal(outside.status, 409);
  assert.equal(outside.json.code, "OUTSIDE_WINDOW");
  assert.equal((await mockState()).requests.length, 0);
  await Contact.updateOne({ _id: cold._id }, { $set: { lastInboundAt: new Date(Date.now() - 25 * 3_600_000) } });
  assert.equal((await send(cold)).status, 409, "25 hours ago is outside the window");

  const warm = await optedWindow();
  const ok = await send(warm);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.accepted, true);
  assert.equal(ok.json.status, "queued", "API acceptance is NOT delivery");
  assert.match(ok.json.note, /not a delivery confirmation/);
  assert.match(ok.json.messageId, /^wamid\.MOCK/);
  const call = (await mockState()).requests.find((r) => r.method === "POST");
  assert.deepEqual(call.json, { messaging_product: "whatsapp", recipient_type: "individual", to: warm.phoneNumber, type: "text", text: { body: "Hello from tests", preview_url: false } });
  const log = await MessageLog.findOne({ messageId: ok.json.messageId }).lean();
  assert.equal(log.status, "queued");
  assert.equal(log.direction, "outbound");
  assert.equal(String(log.contactId), String(warm._id));
  assert.equal((await send(warm, "")).status, 400);
  assert.equal((await send(warm, "x".repeat(4097))).status, 400);
  assert.ok(await ActivityLog.exists({ action: "whatsapp.message_accepted" }));
});

test("template message: approved only, mapping validated, missing data never sent blank", async () => {
  await mock("/__reset");
  const tpl = await MessageTemplate.findOne({ metaTemplateName: "welcome_offer" });
  const rejected = await MessageTemplate.findOne({ metaTemplateName: "old_promo" });
  const contact = await makeContact({ city: "Pune" });
  const noCity = await makeContact({ city: undefined });
  const send = (c, templateId, mapping) => api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(c._id), mode: "template", templateId: String(templateId), mapping } });

  assert.match((await send(contact, rejected._id, {})).json.error, /disabled|rejected/);
  const unmapped = await send(contact, tpl._id, { body: { 1: "name" } });
  assert.equal(unmapped.status, 400);
  assert.match(unmapped.json.error, /\{\{2\}\} is not mapped/);
  assert.equal((await send(contact, tpl._id, { body: { 1: "name", 2: "zodiac" } })).status, 400);
  const missing = await send(noCity, tpl._id, { body: { 1: "name", 2: "city" } });
  assert.equal(missing.status, 400);
  assert.match(missing.json.error, /no value for: city/);
  assert.equal((await mockState()).requests.length, 0, "nothing sent when validation fails");

  const ok = await send(contact, tpl._id, { body: { 1: "name", 2: { static: "20%" } } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.status, "queued");
  const call = (await mockState()).requests.find((r) => r.method === "POST");
  assert.equal(call.json.type, "template");
  assert.deepEqual(call.json.template, { name: "welcome_offer", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: contact.name }, { type: "text", text: "20%" }] }] });
  assert.equal((await send(noCity, tpl._id, { body: { 1: "name", 2: "name" } })).status, 200, "city is only required when the template uses it");

  const named = await MessageTemplate.findOne({ metaTemplateName: "order_update" });
  await mock("/__reset");
  const n = await send(contact, named._id, { body: { first_name: "name", order_id: { static: "A-1001" } } });
  assert.equal(n.status, 200, n.text);
  const body = (await mockState()).requests.find((r) => r.method === "POST").json;
  assert.deepEqual(body.template.components[0].parameters.map((p) => p.parameter_name), ["first_name", "order_id"]);
  assert.equal(body.template.language.code, "en_US");
});

test("media message: Cloudinary file is uploaded to WhatsApp once, then the media id is used", async () => {
  await mock("/__reset");
  const media = await Media.create({ originalName: "offer.pdf", displayName: "Offer", cloudinaryPublicId: "aswm/document/t1.pdf", secureUrl: "https://res.cloudinary.com/testcloud/raw/upload/v1/aswm/document/t1.pdf", resourceType: "raw", kind: "document", mimeType: "application/pdf", bytes: 2048 });
  const image = await Media.create({ originalName: "p.png", cloudinaryPublicId: "aswm/image/t2", secureUrl: "https://res.cloudinary.com/testcloud/image/upload/v1/aswm/image/t2.png", resourceType: "image", kind: "image", mimeType: "image/png", bytes: 1000 });
  const webp = await Media.create({ originalName: "s.webp", cloudinaryPublicId: "aswm/image/t3", secureUrl: "https://res.cloudinary.com/testcloud/image/upload/v1/aswm/image/t3.webp", resourceType: "image", kind: "image", mimeType: "image/webp", bytes: 1000 });
  const contact = await optedWindow();
  const downloads = [];
  const deps = { fetchBuffer: async (url, max) => { downloads.push([url, max]); return Buffer.alloc(2048, 1); } };

  const first = await sendMediaToContact({ contactId: contact._id, mediaId: media._id, caption: "Our offer" }, {}, deps);
  assert.equal(first.status, "queued");
  let state = await mockState();
  assert.equal(state.media.length, 1);
  assert.deepEqual([state.media[0].type, state.media[0].bytes], ["application/pdf", 2048]);
  const sent = state.requests.find((r) => r.path === `${PHONE_ID}/messages`).json;
  assert.deepEqual(sent.document, { id: "MEDIA1", caption: "Our offer", filename: "Offer" });
  assert.equal(sent.type, "document");
  assert.ok(!JSON.stringify(sent).includes("cloudinary"), "WhatsApp receives a media id, never the Cloudinary URL");
  assert.equal(downloads[0][1], 100 * 1024 * 1024);

  await sendMediaToContact({ contactId: contact._id, mediaId: media._id }, {}, deps);
  state = await mockState();
  assert.equal(state.media.length, 1, "media id was cached; no second upload");
  assert.equal(downloads.length, 1);
  assert.equal((await Media.findById(media._id)).whatsapp.mediaId, "MEDIA1");

  await assert.rejects(sendMediaToContact({ contactId: contact._id, mediaId: webp._id }, {}, deps), (e) => e.status === 400 && /sticker/i.test(e.message));
  await sendMediaToContact({ contactId: contact._id, mediaId: image._id, caption: "Look" }, {}, deps);
  assert.equal((await mockState()).requests.filter((r) => r.json?.type === "image").length, 1);
  const cold = await makeContact();
  await assert.rejects(sendMediaToContact({ contactId: cold._id, mediaId: image._id }, {}, deps), (e) => e.code === "OUTSIDE_WINDOW");
  const big = await Media.create({ originalName: "big.png", cloudinaryPublicId: "aswm/image/t4", secureUrl: "https://res.cloudinary.com/testcloud/image/upload/v1/t4.png", resourceType: "image", kind: "image", mimeType: "image/png", bytes: 6 * 1024 * 1024 });
  await assert.rejects(sendMediaToContact({ contactId: contact._id, mediaId: big._id }, {}, deps), /up to 5 MB/);
  const { defaultFetchBuffer } = await import("../../src/services/whatsapp/sendService.js");
  await assert.rejects(defaultFetchBuffer("http://res.cloudinary.com/x.png", 10), /https/);
  await assert.rejects(defaultFetchBuffer("https://evil.example/x.png", 10), /Cloudinary/);
  await assert.rejects(defaultFetchBuffer("https://169.254.169.254/latest/meta-data", 10), /Cloudinary/, "SSRF guard");

  const viaApi = await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(contact._id), mode: "media", mediaId: String(media._id) } });
  assert.equal(viaApi.status, 200, viaApi.text);
  assert.equal(viaApi.json.status, "queued", "cached media id lets the API route work without downloading");
});

test("Meta errors are mapped, stored safely and never leak the token", async () => {
  await mock("/__reset");
  const send = (c) => api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(c._id), mode: "text", text: "Hello" } });
  const cases = [["9001", 422, "131030", /allowed recipient list/], ["9002", 422, "131026", /could not deliver/], ["9003", 409, "131047", /24 hours/], ["9005", 502, "190", /invalid or has expired/], ["9007", 429, "130429", /rate limit/i], ["9008", 503, "1", /temporary problem/]];
  for (const [tail, status, code, pattern] of cases) {
    const c = await optedWindow({ phoneNumber: `919800${tail.padStart(6, "0")}` });
    const before = (await mockState()).requests.length;
    const res = await send(c);
    assert.equal(res.status, status, `${tail}: ${res.text}`);
    assert.match(res.json.error, pattern, tail);
    assert.ok(!res.text.includes(TOKEN) && !res.text.includes("OAuthException") && !res.text.includes("TRACE123"), "raw Meta response is not exposed");
    assert.equal((await mockState()).requests.length - before, 1, "sends are never retried automatically (no duplicate messages)");
    const log = await MessageLog.findOne({ contactId: c._id }).lean();
    assert.equal(log.status, "failed");
    assert.equal(log.errorCode, code);
    assert.ok(log.errorMessage && !log.errorMessage.includes(TOKEN));
  }
  const t = await optedWindow({ phoneNumber: "919800009004" });
  const tpl = await MessageTemplate.findOne({ metaTemplateName: "welcome_offer" });
  const res = await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(t._id), mode: "template", templateId: String(tpl._id), mapping: { body: { 1: "name", 2: { static: "5%" } } } } });
  assert.equal(res.status, 422);
  assert.match(res.json.error, /template does not exist/i);

  const dump = JSON.stringify([await MessageLog.find().lean(), await ActivityLog.find().lean(), await WebhookEvent.find().lean()]);
  assert.ok(!dump.includes(TOKEN) && !dump.includes(APP_SECRET), "no credential in logs or events");
});

test("timeouts are reported safely", async () => {
  await mock("/__reset");
  process.env.WHATSAPP_REQUEST_TIMEOUT_MS = "400";
  try {
    const credentials = await loadCredentials();
    await assert.rejects(graphRequest({ credentials, method: "POST", path: `${PHONE_ID}/messages`, json: { messaging_product: "whatsapp", to: "919800009006", type: "text", text: { body: "x" } } }), (e) => e.category === "network" && /did not answer in time/.test(e.message) && !e.message.includes(TOKEN));
  } finally {
    delete process.env.WHATSAPP_REQUEST_TIMEOUT_MS;
  }
});

// ---------------------------------------------------------------------------
test("webhook handshake: verify token required, challenge echoed safely", async () => {
  const hs = (q) => fetch(`${BASE}/api/webhooks/whatsapp?${new URLSearchParams(q)}`);
  const ok = await hs({ "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "1158201444" });
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "1158201444");
  assert.match(ok.headers.get("content-type"), /text\/plain/);
  assert.equal((await hs({ "hub.mode": "subscribe", "hub.verify_token": "wrong", "hub.challenge": "1" })).status, 403);
  assert.equal((await hs({ "hub.mode": "subscribe", "hub.challenge": "1" })).status, 403);
  assert.equal((await hs({ "hub.mode": "unsubscribe", "hub.verify_token": VERIFY, "hub.challenge": "1" })).status, 403);
  assert.equal((await hs({ "hub.mode": "subscribe", "hub.verify_token": VERIFY, "hub.challenge": "<script>alert(1)</script>" })).status, 403, "no reflected content");
});

test("webhook security: signature required, JSON validated, size limited", async () => {
  const payload = statusEvent("wamid.SEC1", "sent");
  assert.equal((await webhook(payload, { signature: null })).status, 401, "no signature");
  assert.equal((await webhook(payload, { signature: "sha256=deadbeef" })).status, 401, "bad signature");
  assert.equal((await webhook(payload, { signature: sign(JSON.stringify(payload), "a_different_secret_value_12345") })).status, 401, "signed with the wrong secret");
  assert.equal((await webhook(payload, { signature: sign(JSON.stringify(payload) + " ") })).status, 401, "body changed after signing");
  assert.equal((await webhook(null, { raw: "{broken" })).status, 400, "valid signature, invalid JSON");
  assert.equal((await webhook({ object: "page", entry: [] })).json.ignored, true);
  const big = JSON.stringify({ object: "whatsapp_business_account", pad: "x".repeat(1_100_000) });
  assert.equal((await webhook(null, { raw: big })).status, 413);
  assert.equal(await WebhookEvent.countDocuments(), 0, "nothing was stored for rejected requests");
  await AppSetting.deleteOne({ key: "whatsapp.app_secret" });
  assert.equal((await webhook(payload)).status, 503, "no app secret saved means the webhook refuses events");
  await put({ appSecret: APP_SECRET });
});

test("webhook statuses: delivery is only reported when Meta says so", async () => {
  await mock("/__reset");
  const contact = await optedWindow();
  const sent = await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(contact._id), mode: "text", text: "Status test" } });
  const id = sent.json.messageId;
  const stats = async () => (await api("/api/dashboard/stats?range=7d")).json.cards;
  const base = await stats();

  assert.equal((await MessageLog.findOne({ messageId: id })).status, "queued");
  assert.equal((await stats()).messagesSent, base.messagesSent, "accepted by the API is not counted as sent");

  const a = await webhook(statusEvent(id, "sent"));
  assert.equal(a.status, 200);
  assert.equal(a.json.statusUpdates, 1);
  assert.equal((await MessageLog.findOne({ messageId: id })).status, "sent");
  assert.equal((await stats()).messagesSent, base.messagesSent + 1);
  assert.equal((await stats()).messagesDelivered, base.messagesDelivered);

  await webhook(statusEvent(id, "delivered"));
  assert.equal((await stats()).messagesDelivered, base.messagesDelivered + 1);
  await webhook(statusEvent(id, "read"));
  assert.equal((await MessageLog.findOne({ messageId: id })).status, "read");
  assert.equal((await stats()).messagesRead, base.messagesRead + 1);
  const late = await webhook(statusEvent(id, "delivered", { timestamp: String(Math.floor(Date.now() / 1000) - 60) }));
  assert.equal(late.json.statusUpdates, 0, "late delivered cannot overwrite read");
  assert.equal((await MessageLog.findOne({ messageId: id })).status, "read");

  const same = JSON.stringify(statusEvent(id, "read"));
  await webhook(null, { raw: same });
  const dup = await webhook(null, { raw: same });
  assert.equal(dup.json.duplicate, true, "identical delivery is ignored");
  assert.equal(await WebhookEvent.countDocuments({ eventKey: { $exists: true } }) >= 3, true);

  const other = await optedWindow();
  const f = (await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(other._id), mode: "text", text: "Will fail later" } })).json.messageId;
  const failed = await webhook(statusEvent(f, "failed", { errors: [{ code: 131026, title: "Message undeliverable", message: "Message undeliverable" }] }));
  assert.equal(failed.status, 200);
  const flog = await MessageLog.findOne({ messageId: f }).lean();
  assert.equal(flog.status, "failed");
  assert.equal(flog.errorCode, "131026");
  assert.match(flog.errorMessage, /could not deliver/);
  assert.equal((await webhook(statusEvent("unknown-id-123", "delivered"))).json.ignored, 1, "unknown message ids are ignored");
  assert.equal((await webhook(statusEvent("bad id with spaces", "sent"))).json.ignored, 1);
  assert.equal((await webhook(statusEvent(id, "exploded"))).json.ignored, 1);
});

test("webhook statuses update campaign recipients and counters", async () => {
  const g = await ContactGroup.create({ name: "Webhook group" });
  const people = [await makeContact({ groups: [g._id] }), await makeContact({ groups: [g._id] }), await makeContact({ groups: [g._id] })];
  const campaign = await createCampaign({ name: "Webhook campaign", messageType: "text", messageContent: "Hi", targetGroups: [g._id] });
  const { buildRecipients } = await import("../../src/services/recipientService.js");
  await buildRecipients(campaign._id);
  const recipients = await CampaignRecipient.find({ campaignId: campaign._id }).sort({ _id: 1 });
  const ids = recipients.map((r, i) => `wamid.CAMP${i}`);
  await Promise.all(recipients.map((r, i) => CampaignRecipient.updateOne({ _id: r._id }, { $set: { status: "queued", messageId: ids[i] } })));
  await webhook(statusEvent(ids[0], "sent"));
  await webhook(statusEvent(ids[0], "delivered"));
  await webhook(statusEvent(ids[0], "read"));
  await webhook(statusEvent(ids[1], "sent"));
  await webhook(statusEvent(ids[1], "delivered"));
  await webhook(statusEvent(ids[2], "failed", { errors: [{ code: 131049, title: "Not delivered" }] }));
  const c = await Campaign.findById(campaign._id).lean();
  assert.deepEqual([c.totalRecipients, c.sentCount, c.deliveredCount, c.readCount, c.failedCount, c.queuedCount], [3, 2, 2, 1, 1, 0]);
  const failedRecipient = await CampaignRecipient.findOne({ messageId: ids[2] }).lean();
  assert.equal(failedRecipient.status, "failed");
  assert.equal(failedRecipient.errorCode, "131049");
  assert.match(failedRecipient.errorMessage, /marketing message/);
});

test("webhook inbound: opens the 24h window, keeps text out of raw events, STOP opts out", async () => {
  const contact = await makeContact();
  const inbound = (from, body, id) => wrap({ contacts: [{ profile: { name: "Secret Name" }, wa_id: from }], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body } }] });
  assert.equal((await Contact.findById(contact._id)).lastInboundAt, null);
  const r = await webhook(inbound(contact.phoneNumber, "Hello, I want to know more private details", "wamid.IN1"));
  assert.equal(r.json.inbound, 1);
  assert.ok((await Contact.findById(contact._id)).lastInboundAt, "contact can now receive free-form replies");
  const log = await MessageLog.findOne({ messageId: "wamid.IN1" }).lean();
  assert.equal(log.direction, "inbound");
  assert.equal(String(log.contactId), String(contact._id));
  assert.equal(log.content, "Hello, I want to know more private details", "text is kept in the message log for the inbox");
  const stored = JSON.stringify(await WebhookEvent.find().lean());
  assert.ok(!stored.includes("private details") && !stored.includes("Secret Name"), "message text and profile names are not kept in raw webhook events");
  assert.equal((await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(contact._id), mode: "text", text: "Reply" } })).status, 200);

  await webhook(inbound(contact.phoneNumber, "Please stop sending me things", "wamid.IN2"));
  assert.equal((await Contact.findById(contact._id)).whatsappOptIn, true, "a sentence containing 'stop' is not an opt-out");
  const stop = await webhook(inbound(contact.phoneNumber, " STOP ", "wamid.IN3"));
  assert.equal(stop.json.optOuts, 1);
  const after = await Contact.findById(contact._id).lean();
  assert.equal(after.whatsappOptIn, false);
  assert.equal(after.status, "unsubscribed");
  assert.ok(after.optOutAt);
  assert.ok(await Unsubscribe.exists({ phoneNumber: contact.phoneNumber, source: "whatsapp_reply" }));
  assert.equal((await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(contact._id), mode: "text", text: "Again" } })).status, 409, "opted-out contacts can no longer be messaged");

  const stranger = "919811122233";
  await webhook(inbound(stranger, "STOP", "wamid.IN4"));
  assert.ok(await Unsubscribe.exists({ phoneNumber: stranger }), "unknown numbers that say STOP are suppressed");
  assert.equal(await Contact.countDocuments({ phoneNumber: stranger }), 0, "an inbound message never creates a contact or consent");
  await webhook(inbound(stranger, "hi", "wamid.IN1"));
  assert.equal(await MessageLog.countDocuments({ messageId: "wamid.IN1" }), 1, "duplicate inbound ids are ignored");
});

test("webhook template status updates", async () => {
  const tpl = await MessageTemplate.findOne({ metaTemplateName: "welcome_offer" });
  await webhook(wrap({ event: "PAUSED", message_template_id: tpl.metaTemplateId, message_template_name: "welcome_offer", message_template_language: "en", reason: "NONE" }, "message_template_status_update"));
  assert.equal((await MessageTemplate.findById(tpl._id)).status, "paused");
  await webhook(wrap({ event: "REJECTED", message_template_id: tpl.metaTemplateId, reason: "INVALID_FORMAT" }, "message_template_status_update"));
  const t = await MessageTemplate.findById(tpl._id);
  assert.equal(t.status, "rejected");
  assert.equal(t.rejectedReason, "INVALID_FORMAT");
  await webhook(wrap({ event: "APPROVED", message_template_id: tpl.metaTemplateId }, "message_template_status_update"));
  assert.equal((await MessageTemplate.findById(tpl._id)).status, "approved");
});

test("test sends are rate limited per admin", async () => {
  await LoginAttempt.deleteMany({});
  const contact = await makeContact();
  let last;
  for (let i = 0; i < 11; i++) last = await api("/api/whatsapp/test-message", { method: "POST", body: { contactId: String(contact._id), mode: "text", text: "x" } });
  assert.equal(last.status, 429);
  assert.ok(last.json.retryAfter > 0);
  await LoginAttempt.deleteMany({});
});
