/** Phase 8: template management (stats, listing, sync, builder, Meta submission, campaign validation). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectDB, disconnectDB } from "../../src/lib/db/connect.js";
import { ActivityLog, AppSetting, Campaign, Contact, ContactGroup, LoginAttempt, Media, MessageTemplate } from "../../src/models/index.js";
import { cleanDraft, emptyDraft, placeholders, slugifyName, toMetaComponents, validateDraft } from "../../src/lib/templates/builder.js";
import { submitTemplate, refreshTemplateStatus } from "../../src/services/whatsapp/templateSubmission.js";
import { loadCredentials } from "../../src/services/whatsapp/credentials.js";
import { createCampaign, scheduleCampaign, setCampaignStatus, updateCampaign } from "../../src/services/campaignService.js";
import { req, login, ensureTestAdmin } from "./helpers.mjs";

const GRAPH = process.env.WHATSAPP_GRAPH_BASE_URL;
const TOKEN = process.env.MOCK_WA_TOKEN;
let cookie;
const api = (path, opts = {}) => req(path, { cookie, ...opts });
const post = (path, body) => api(path, { method: "POST", body: body ?? {} });
const mock = (path, body) => fetch(`${GRAPH}${path}`, { method: "POST", body: JSON.stringify(body || {}) }).then((r) => r.json());
const mockState = () => fetch(`${GRAPH}/__state`).then((r) => r.json());
const saveSettings = (extra = {}) => api("/api/whatsapp/settings", { method: "PUT", body: { appId: process.env.MOCK_WA_APP_ID, businessAccountId: process.env.MOCK_WA_WABA_ID, phoneNumberId: process.env.MOCK_WA_PHONE_ID, apiVersion: "v25.0", accessToken: TOKEN, appSecret: process.env.MOCK_WA_APP_SECRET, ...extra } });

const goodDraft = (over = {}) => ({
  name: "Summer sale", metaTemplateName: "summer_sale", category: "MARKETING", language: "en",
  header: { type: "NONE", text: "", example: "", mediaId: "" },
  body: { text: "Hi {{1}}, enjoy {{2}} off this week. Shop now!", examples: ["Asha", "20%"] },
  footer: "Reply STOP to opt out", buttons: [{ type: "QUICK_REPLY", text: "Stop promotions" }],
  ...over,
});

async function makeTemplate(over = {}) {
  return MessageTemplate.create({ name: "Test template", metaTemplateName: `tpl_${Math.random().toString(36).slice(2, 9)}`, language: "en", category: "MARKETING", status: "approved", metaTemplateId: String(Math.floor(Math.random() * 1e9)), components: [{ type: "BODY", text: "Hi {{1}}, offer in {{2}}" }], ...over });
}
const media = (over = {}) => Media.create({ originalName: "m.jpg", cloudinaryPublicId: `aswm/image/${Math.random().toString(36).slice(2)}`, secureUrl: "https://res.cloudinary.com/testcloud/image/upload/v1/m.jpg", resourceType: "image", kind: "image", mimeType: "image/jpeg", bytes: 1000, ...over });

before(async () => {
  await ensureTestAdmin();
  await Promise.all([MessageTemplate, Campaign, Media, Contact, ContactGroup, AppSetting, ActivityLog, LoginAttempt].map((M) => M.deleteMany({})));
  await mock("/__reset");
  ({ cookie } = await login());
  assert.equal((await saveSettings()).status, 200);
});
after(() => disconnectDB());

// ---------------------------------------------------------------------------
test("builder rules: valid draft, every kind of mistake, Meta components", () => {
  assert.equal(validateDraft(goodDraft()).valid, true);
  assert.equal(slugifyName("Summer Sale 2026!"), "summer_sale_2026");
  assert.deepEqual(placeholders("a {{1}} b {{ 2 }} {{name}}"), { numbers: [1, 2], invalid: ["name"] });

  const err = (over) => validateDraft(goodDraft(over)).errors;
  assert.ok(err({ name: " " }).name);
  assert.ok(err({ metaTemplateName: "Has Caps" }).metaTemplateName);
  assert.ok(err({ category: "AUTHENTICATION" }).category);
  assert.ok(err({ language: "english" }).language);
  assert.ok(err({ body: { text: "", examples: [] } }).body);
  assert.match(err({ body: { text: "x".repeat(1025), examples: [] } }).body, /1024/);
  assert.match(err({ body: { text: "Hi {{name}}", examples: [] } }).body, /numbered/);
  assert.match(err({ body: { text: "Hi {{1}} and {{3}}", examples: ["a", "b"] } }).body, /order/);
  assert.match(err({ body: { text: "Hi {{1}}{{2}} there", examples: ["a", "b"] } }).body, /next to each other/);
  assert.match(err({ body: { text: "Hi {{1 there", examples: ["a"] } }).body, /not closed/);
  assert.ok(err({ body: { text: "Hi {{1}} and {{2}}", examples: ["a"] } }).bodyExamples, "every variable needs an example");
  assert.ok(validateDraft(goodDraft({ body: { text: "{{1}} is here, shop now at our store", examples: ["Asha"] } })).warnings.some((w) => /starts with a variable/.test(w)));
  assert.ok(err({ footer: "Hi {{1}}" }).footer);
  assert.ok(err({ footer: "x".repeat(61) }).footer);
  assert.match(err({ header: { type: "TEXT", text: "x".repeat(61) } }).headerText, /60/);
  assert.ok(err({ header: { type: "TEXT", text: "Hello {{1}}", example: "" } }).headerExample);
  assert.match(err({ header: { type: "TEXT", text: "{{1}} and {{2}}", example: "a" } }).headerText, /at most 1/);
  assert.ok(err({ header: { type: "IMAGE", mediaId: "" } }).headerMedia, "media headers need an example file");
  assert.equal(validateDraft(goodDraft({ header: { type: "IMAGE", mediaId: "64b000000000000000000001" } })).valid, true);
  assert.ok(err({ buttons: [{ type: "QUICK_REPLY", text: "" }] })["button.0.text"]);
  assert.ok(err({ buttons: [{ type: "QUICK_REPLY", text: "x".repeat(26) }] })["button.0.text"]);
  assert.ok(err({ buttons: [{ type: "QUICK_REPLY", text: "A" }, { type: "QUICK_REPLY", text: "a" }] })["button.1.text"], "duplicate text");
  assert.ok(err({ buttons: [{ type: "URL", text: "Open", url: "http://insecure.com" }] })["button.0.url"]);
  assert.ok(err({ buttons: [{ type: "URL", text: "Open", url: "https://x.co/{{1}}" }] })["button.0.example"], "dynamic link needs an example");
  assert.ok(err({ buttons: [{ type: "URL", text: "Open", url: "https://x.co/{{1}}/more" }] })["button.0.url"], "variable only at the end");
  assert.equal(validateDraft(goodDraft({ buttons: [{ type: "URL", text: "Open", url: "https://x.co/{{1}}", example: "https://x.co/abc" }] })).valid, true);
  assert.ok(err({ buttons: [{ type: "PHONE_NUMBER", text: "Call", phoneNumber: "98765" }] })["button.0.phoneNumber"]);
  assert.ok(err({ buttons: [{ type: "COPY_CODE", example: "bad code!" }] })["button.0.example"]);
  assert.ok(err({ buttons: [{ type: "URL", text: "A", url: "https://a.co" }, { type: "URL", text: "B", url: "https://b.co" }, { type: "URL", text: "C", url: "https://c.co" }] }).buttons);
  assert.match(err({ buttons: [{ type: "QUICK_REPLY", text: "A" }, { type: "URL", text: "B", url: "https://b.co" }, { type: "QUICK_REPLY", text: "C" }] }).buttons, /together/);
  assert.ok(err({ buttons: Array.from({ length: 11 }, (_, i) => ({ type: "QUICK_REPLY", text: `B${i}` })) }).buttons);

  const c = toMetaComponents(goodDraft({ header: { type: "TEXT", text: "Sale for {{1}}", example: "Asha" }, buttons: [{ type: "QUICK_REPLY", text: "Stop" }, { type: "URL", text: "Open", url: "https://x.co/{{1}}", example: "https://x.co/a" }] }));
  assert.deepEqual(c[0], { type: "HEADER", format: "TEXT", text: "Sale for {{1}}", example: { header_text: ["Asha"] } });
  assert.deepEqual(c[1], { type: "BODY", text: "Hi {{1}}, enjoy {{2}} off this week. Shop now!", example: { body_text: [["Asha", "20%"]] } });
  assert.deepEqual(c[2], { type: "FOOTER", text: "Reply STOP to opt out" });
  assert.deepEqual(c[3].buttons, [{ type: "QUICK_REPLY", text: "Stop" }, { type: "URL", text: "Open", url: "https://x.co/{{1}}", example: ["https://x.co/a"] }]);
  assert.deepEqual(toMetaComponents(goodDraft({ header: { type: "IMAGE", mediaId: "x" } }), { headerHandle: "4::H" })[0], { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::H"] } });
  const cleaned = cleanDraft({ ...goodDraft(), status: "approved", metaTemplateId: "1", evil: { $gt: 1 } });
  assert.equal(cleaned.status, undefined);
  assert.equal(cleaned.evil, undefined);
  assert.equal(emptyDraft().category, "MARKETING");
});

test("template endpoints need a session", async () => {
  const id = "64b000000000000000000001";
  for (const [method, path] of [["GET", "/api/templates"], ["POST", "/api/templates"], ["GET", "/api/templates/stats"], ["GET", `/api/templates/${id}`], ["PATCH", `/api/templates/${id}`], ["DELETE", `/api/templates/${id}`], ["POST", `/api/templates/${id}/submit`], ["POST", `/api/templates/${id}/refresh`], ["POST", `/api/templates/${id}/validate`], ["POST", "/api/templates/sync"], ["GET", "/api/campaigns"], ["POST", "/api/campaigns"]]) {
    assert.equal((await req(path, { method, body: method === "GET" ? undefined : {} })).status, 401, `${method} ${path}`);
  }
});

test("dashboard numbers and listing columns", async () => {
  await MessageTemplate.deleteMany({});
  const mk = (status, over = {}) => makeTemplate({ status, ...over });
  await mk("approved"); await mk("approved", { language: "hi", category: "UTILITY" }); await mk("pending"); await mk("rejected", { rejectedReason: "INVALID_FORMAT" }); await mk("paused"); await mk("disabled");
  await mk("draft", { origin: "local", metaTemplateId: undefined, name: "Local draft", builder: goodDraft() });
  const s = (await api("/api/templates/stats")).json;
  assert.deepEqual([s.total, s.approved, s.pending, s.rejected, s.paused, s.disabled, s.drafts], [7, 2, 1, 1, 1, 1, 1]);
  assert.deepEqual(s.languages, ["en", "hi"]);
  assert.equal(s.categories.UTILITY, 1);
  assert.equal(s.lastSync, null);

  const list = (await api("/api/templates?limit=50")).json;
  assert.equal(list.pagination.total, 7);
  const row = list.items.find((t) => t.status === "rejected");
  for (const field of ["name", "category", "language", "status", "metaTemplateId", "updatedAt"]) assert.ok(row[field], `${field} is listed`);
  assert.equal(list.items.find((t) => t.origin === "local").metaTemplateId, undefined, "local drafts have no Meta id yet");
  assert.equal((await api("/api/templates?status=approved")).json.pagination.total, 2);
  assert.equal((await api("/api/templates?category=UTILITY")).json.pagination.total, 1);
  assert.equal((await api("/api/templates?language=hi")).json.pagination.total, 1);
  assert.equal((await api("/api/templates?origin=local")).json.pagination.total, 1);
  assert.equal((await api("/api/templates?search=local")).json.pagination.total, 1);
  assert.equal((await api("/api/templates?limit=3&page=3")).json.items.length, 1);
  const sorted = (await api("/api/templates?sort=updatedAt&limit=50")).json.items;
  assert.ok(new Date(sorted[0].updatedAt) <= new Date(sorted.at(-1).updatedAt));
  assert.equal((await api("/api/templates?sort=builder")).status, 200, "unknown sort falls back");
});

test("sync: statuses, content, deleted templates, drafts untouched, API errors", async () => {
  await MessageTemplate.deleteMany({});
  await mock("/__reset");
  const draft = await makeTemplate({ status: "draft", origin: "local", metaTemplateId: undefined, metaTemplateName: "my_local_draft", name: "My local draft", builder: goodDraft() });
  const first = await post("/api/templates/sync");
  assert.equal(first.status, 200);
  assert.deepEqual([first.json.fetched, first.json.created, first.json.disabled], [4, 3, 0]);
  assert.equal(first.json.skipped, 1, "template with an invalid name is skipped");
  const byName = Object.fromEntries((await MessageTemplate.find({ origin: "meta" }).lean()).map((t) => [t.metaTemplateName, t]));
  assert.equal(byName.welcome_offer.status, "approved");
  assert.equal(byName.old_promo.status, "rejected");
  assert.equal(byName.old_promo.rejectedReason, "INVALID_FORMAT");
  assert.equal(byName.order_update.parameterFormat, "NAMED");
  assert.ok(byName.welcome_offer.lastSyncedAt);

  // statuses are synchronised
  await MessageTemplate.updateOne({ metaTemplateName: "welcome_offer" }, { $set: { status: "pending", components: [] } });
  const second = (await post("/api/templates/sync")).json;
  assert.equal(second.created, 0);
  assert.deepEqual(second.changes, [{ name: "welcome_offer", language: "en", from: "pending", to: "approved" }]);
  assert.equal((await MessageTemplate.findOne({ metaTemplateName: "welcome_offer" })).components.length, 2, "content refreshed too");

  // deleted in Meta -> disabled, never deleted; local draft untouched
  await mock("/__mode", { mode: "templates_removed" });
  const third = (await post("/api/templates/sync")).json;
  assert.equal(third.disabled, 1);
  assert.deepEqual(third.changes.find((c) => c.name === "old_promo"), { name: "old_promo", language: "en", from: "rejected", to: "disabled" });
  assert.equal((await MessageTemplate.findOne({ metaTemplateName: "old_promo" })).status, "disabled");
  assert.equal((await MessageTemplate.findById(draft._id)).status, "draft", "local drafts are never touched by sync");
  const stats = (await api("/api/templates/stats")).json;
  assert.equal(stats.lastSync.ok, true);
  assert.equal(stats.lastSync.disabled, 1);

  // API errors are reported and remembered
  await mock("/__mode", { mode: "down" });
  const down = await post("/api/templates/sync");
  assert.equal(down.status, 503);
  assert.match(down.json.error, /temporary problem|reach/i);
  const afterDown = (await api("/api/templates/stats")).json.lastSync;
  assert.equal(afterDown.ok, false);
  assert.ok(afterDown.error);
  await mock("/__reset");
  await saveSettings({ accessToken: "EAAwrongtokenwrongtokenwrong12345" });
  const bad = await post("/api/templates/sync");
  assert.equal(bad.status, 502);
  assert.match(bad.json.error, /invalid or has expired/);
  assert.ok(!bad.text.includes("EAAwrong"));
  await saveSettings();
  assert.equal((await post("/api/templates/sync")).status, 200, "recovers after the token is fixed");
  assert.equal((await api("/api/templates/stats")).json.lastSync.ok, true);
  await api("/api/whatsapp/settings", { method: "PUT", body: { clear: ["accessToken"] } });
  assert.equal((await post("/api/templates/sync")).status, 400);
  await saveSettings();
});

test("builder API: local drafts are saved as drafts and can never be approved locally", async () => {
  await MessageTemplate.deleteMany({});
  const created = await post("/api/templates", { ...goodDraft(), status: "approved", metaTemplateId: "123", origin: "meta" });
  assert.equal(created.status, 201, created.text);
  const t = created.json.template;
  assert.equal(t.status, "draft", "a locally created template is NOT approved");
  assert.equal(t.origin, "local");
  assert.equal(t.metaTemplateId, undefined, "body fields cannot set a Meta id");
  assert.equal(t.metaTemplateName, "summer_sale");
  assert.deepEqual(t.components.map((c) => c.type), ["BODY", "FOOTER", "BUTTONS"]);
  assert.equal(t.components[0].example.body_text[0][1], "20%");
  assert.equal(t.builder.body.text, goodDraft().body.text);
  assert.ok(created.json.warnings.every((w) => typeof w === "string"));
  assert.ok(await ActivityLog.exists({ action: "template.created" }));

  const dup = await post("/api/templates", goodDraft());
  assert.equal(dup.status, 409, "same name + language already exists");
  assert.equal((await post("/api/templates", { ...goodDraft(), language: "hi", metaTemplateName: "summer_sale" })).status, 201, "same name in another language is fine");

  const bad = await post("/api/templates", { ...goodDraft({ metaTemplateName: "Bad Name", body: { text: "Hi {{1}} and {{2}} today", examples: ["a"] } }) });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.details.metaTemplateName && bad.json.details.bodyExamples);
  assert.equal((await post("/api/templates", goodDraft({ header: { type: "IMAGE", mediaId: "" } }), 400)).status, 400);
  const video = await media({ kind: "video", resourceType: "video", mimeType: "video/mp4" });
  const wrong = await post("/api/templates", goodDraft({ metaTemplateName: "img_header", header: { type: "IMAGE", mediaId: String(video._id) } }));
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.details.headerMedia, /image.*video/);
  assert.equal((await post("/api/templates", goodDraft({ metaTemplateName: "ghost", header: { type: "IMAGE", mediaId: "64b000000000000000000009" } }))).status, 400);

  const upd = await api(`/api/templates/${t._id}`, { method: "PATCH", body: { ...goodDraft(), body: { text: "Hello {{1}}, big sale today only!", examples: ["Asha"] } } });
  assert.equal(upd.status, 200, upd.text);
  assert.equal(upd.json.template.components[0].text, "Hello {{1}}, big sale today only!");
  assert.equal(upd.json.template.status, "draft");
  assert.equal((await api(`/api/templates/${t._id}`, { method: "PATCH", body: { ...goodDraft(), name: "" } })).status, 400);
  assert.equal((await api(`/api/templates/${t._id}`)).json.template.builder.body.examples[0], "Asha");

  const metaOne = await makeTemplate({ status: "approved" });
  assert.equal((await api(`/api/templates/${metaOne._id}`, { method: "PATCH", body: goodDraft() })).status, 409, "Meta templates are not edited here");
  assert.equal((await api(`/api/templates/${metaOne._id}`, { method: "DELETE" })).status, 409);
  assert.equal((await api(`/api/templates/${t._id}`, { method: "DELETE" })).json.deleted, true);
  assert.equal((await api(`/api/templates/${t._id}`)).status, 404);
  assert.equal((await api("/api/templates/not-an-id")).status, 400);
  await MessageTemplate.deleteMany({});
});

test("submission to Meta: stored as pending with the Meta id, never approved locally", async () => {
  await MessageTemplate.deleteMany({});
  await mock("/__reset");
  const draft = (await post("/api/templates", goodDraft())).json.template;
  const res = await post(`/api/templates/${draft._id}/submit`);
  assert.equal(res.status, 201, res.text);
  const t = res.json.template;
  assert.equal(t.status, "pending");
  assert.match(t.metaTemplateId, /^9900\d+$/);
  assert.ok(t.submittedAt);
  assert.equal(t.submissionError, undefined);
  const sent = (await mockState()).created[0];
  assert.deepEqual([sent.name, sent.language, sent.category], ["summer_sale", "en", "MARKETING"]);
  assert.deepEqual(sent.components.map((c) => c.type), ["BODY", "FOOTER", "BUTTONS"]);
  assert.deepEqual(sent.components[0].example, { body_text: [["Asha", "20%"]] });
  const call = (await mockState()).requests.find((r) => r.path.endsWith("/message_templates") && r.method === "POST");
  assert.equal(call.tokenOk, true);
  assert.equal(call.tokenInUrl, undefined);
  assert.ok(!res.text.includes(TOKEN));
  assert.ok(await ActivityLog.exists({ action: "template.submitted" }));
  assert.equal((await post(`/api/templates/${draft._id}/submit`)).status, 409, "cannot be submitted twice");
  assert.equal((await api(`/api/templates/${draft._id}`, { method: "PATCH", body: goodDraft() })).status, 409, "no edits after submission");

  // Meta answers APPROVED immediately: the app still stores pending until a sync confirms it
  await mock("/__mode", { mode: "tpl_instant_approved" });
  const d2 = (await post("/api/templates", goodDraft({ metaTemplateName: "instant_one" }))).json.template;
  assert.equal((await post(`/api/templates/${d2._id}/submit`)).json.template.status, "pending");

  // Meta re-categorises
  await mock("/__mode", { mode: "tpl_recategorised" });
  const d3 = (await post("/api/templates", goodDraft({ metaTemplateName: "recat_one" }))).json.template;
  assert.equal((await post(`/api/templates/${d3._id}/submit`)).json.template.category, "UTILITY");

  // Meta refuses: friendly reason, template stays an editable draft
  for (const [mode, pattern, name] of [["tpl_exists", /already exists/, "exists_one"], ["tpl_content", /start or end/, "content_one"]]) {
    await mock("/__mode", { mode });
    const d = (await post("/api/templates", goodDraft({ metaTemplateName: name }))).json.template;
    const r = await post(`/api/templates/${d._id}/submit`);
    assert.equal(r.status, 422, mode);
    assert.match(r.json.error, pattern);
    assert.ok(!r.text.includes(TOKEN) && !r.text.includes("TRACE123"));
    const after = await MessageTemplate.findById(d._id).lean();
    assert.equal(after.status, "draft");
    assert.equal(after.metaTemplateId, undefined);
    assert.match(after.submissionError, pattern);
  }
  await mock("/__mode", { mode: "tpl_noid" });
  const d4 = (await post("/api/templates", goodDraft({ metaTemplateName: "noid_one" }))).json.template;
  assert.equal((await post(`/api/templates/${d4._id}/submit`)).status, 502);
  assert.equal((await MessageTemplate.findById(d4._id)).status, "draft");
  await mock("/__reset");

  // credentials: App ID is needed for media examples; token must be valid
  const d5 = (await post("/api/templates", goodDraft({ metaTemplateName: "creds_one" }))).json.template;
  await saveSettings({ accessToken: "EAAexpiredexpiredexpiredexpired12" });
  const bad = await post(`/api/templates/${d5._id}/submit`);
  assert.equal(bad.status, 502);
  assert.match(bad.json.error, /invalid or has expired/);
  await saveSettings();
  await api("/api/whatsapp/settings", { method: "PUT", body: { clear: ["appId"] } });
  assert.equal((await post(`/api/templates/${d5._id}/submit`)).status, 400, "Meta App ID required");
  assert.match((await post(`/api/templates/${d5._id}/submit`)).json.error, /Meta App ID/);
  await saveSettings();
  assert.equal((await post(`/api/templates/${d5._id}/submit`)).status, 201);

  // tampered draft is re-validated on submit
  const d6 = (await post("/api/templates", goodDraft({ metaTemplateName: "tamper_one" }))).json.template;
  await MessageTemplate.updateOne({ _id: d6._id }, { $set: { "builder.body.text": "x".repeat(2000) } });
  assert.equal((await post(`/api/templates/${d6._id}/submit`)).status, 400);
  const metaOnly = await makeTemplate({ status: "approved" });
  assert.equal((await post(`/api/templates/${metaOnly._id}/submit`)).status, 409);
});

test("submission with an image header uploads the example file to Meta first", async () => {
  await mock("/__reset");
  const m = await media({ bytes: 1234 });
  const draft = (await post("/api/templates", goodDraft({ metaTemplateName: "image_sale", header: { type: "IMAGE", mediaId: String(m._id) } }))).json.template;
  const credentials = await loadCredentials({ needs: ["accessToken", "businessAccountId", "appId"] });
  const downloads = [];
  const t = await submitTemplate(draft._id, { credentials }, { fetchBuffer: async (url, max) => { downloads.push([url, max]); return Buffer.alloc(1234, 7); } });
  assert.equal(t.status, "pending");
  const state = await mockState();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0][1], 5 * 1024 * 1024);
  const session = state.requests.find((r) => r.path === `${process.env.MOCK_WA_APP_ID}/uploads`);
  assert.deepEqual([session.query.file_length, session.query.file_type, session.query.file_name], ["1234", "image/jpeg", "m.jpg"]);
  const bytes = state.requests.find((r) => r.path.startsWith("upload:"));
  assert.equal(bytes.tokenOk, true, "resumable upload authenticates with the OAuth scheme");
  assert.equal(state.uploads.find((u) => u.stage === "bytes").bytes, 1234);
  assert.equal(state.created[0].components[0].example.header_handle[0], "4::MOCKHANDLE1234");
  assert.equal(t.components[0].format, "IMAGE");

  const video = await media({ kind: "video", resourceType: "video", mimeType: "video/mp4" });
  const d2 = (await post("/api/templates", goodDraft({ metaTemplateName: "video_sale", header: { type: "VIDEO", mediaId: String(video._id) } }))).json.template;
  await Media.updateOne({ _id: video._id }, { $set: { kind: "image" } });
  await assert.rejects(submitTemplate(d2._id, { credentials }, { fetchBuffer: async () => Buffer.alloc(10) }), (e) => e.status === 400 && /needs a video/.test(e.message));
  await Media.updateOne({ _id: video._id }, { $set: { kind: "video", bytes: 6 * 1024 * 1024 } });
  await assert.rejects(submitTemplate(d2._id, { credentials }, { fetchBuffer: async () => Buffer.alloc(10) }), /5 MB/);
  await Media.deleteOne({ _id: video._id });
  await assert.rejects(submitTemplate(d2._id, { credentials }, { fetchBuffer: async () => Buffer.alloc(10) }), (e) => e.status === 400);
});

test("tracking approval: refresh one template from Meta", async () => {
  await mock("/__reset");
  const pending = await makeTemplate({ status: "pending", metaTemplateId: "55501", components: [] });
  await mock("/__statuses", { 55501: { name: "t", status: "APPROVED", components: [{ type: "BODY", text: "Approved body {{1}}" }] } });
  const ok = await post(`/api/templates/${pending._id}/refresh`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.template.status, "approved");
  assert.equal(ok.json.template.components[0].text, "Approved body {{1}}");
  await mock("/__statuses", { 55501: { name: "t", status: "REJECTED", reason: "INVALID_FORMAT", components: [] } });
  const rej = (await post(`/api/templates/${pending._id}/refresh`)).json.template;
  assert.equal(rej.status, "rejected");
  assert.equal(rej.rejectedReason, "INVALID_FORMAT");
  await mock("/__statuses", { 55501: { name: "t", status: "SOMETHING_NEW", components: [] } });
  assert.equal((await post(`/api/templates/${pending._id}/refresh`)).json.template.status, "pending", "unknown Meta statuses are never treated as approved");
  const unknown = await makeTemplate({ status: "pending", metaTemplateId: "99999999" });
  const nf = await post(`/api/templates/${unknown._id}/refresh`);
  assert.equal(nf.status, 404);
  assert.match(nf.json.error, /sync/i);
  const local = await makeTemplate({ origin: "local", status: "draft", metaTemplateId: undefined });
  assert.equal((await post(`/api/templates/${local._id}/refresh`)).status, 409);
});

// ---------------------------------------------------------------------------
test("campaign validation: status, language, variables, header, buttons", async () => {
  const group = await ContactGroup.create({ name: "Tpl audience" });
  for (const [n, city] of [["A", "Delhi"], ["B", undefined], ["C", ""]]) await Contact.create({ name: n, countryCode: "91", phoneNumber: `919${Math.floor(Math.random() * 1e9)}`.slice(0, 12), city, groups: [group._id], whatsappOptIn: true, optInSource: "website" });
  const validate = (t, body) => post(`/api/templates/${t._id}/validate`, { groupIds: [String(group._id)], ...body });
  const body2 = { body: { 1: "name", 2: "city" } };

  const ok = await makeTemplate();
  const good = (await validate(ok, { mapping: body2 })).json;
  assert.equal(good.valid, true, good.problems.join("; "));
  assert.equal(good.coverage.audience, 3);
  assert.ok(good.warnings.some((w) => /2 of 3 contacts have no city/.test(w)));
  assert.deepEqual(good.required.body, ["1", "2"]);

  for (const status of ["draft", "pending", "rejected", "paused", "disabled"]) {
    const t = await makeTemplate({ status });
    const r = (await validate(t, { mapping: body2 })).json;
    assert.equal(r.valid, false, status);
    assert.match(r.problems[0], new RegExp(`is ${status}`), status);
  }
  assert.match((await validate(ok, { mapping: body2, language: "hi" })).json.problems.join(" "), /language "en", not "hi"/);
  const hindi = await makeTemplate({ language: "hi", metaTemplateName: ok.metaTemplateName });
  assert.deepEqual((await validate(ok, { mapping: body2 })).json.otherLanguages, ["hi"]);
  assert.ok(hindi);
  await MessageTemplate.collection.updateOne({ _id: ok._id }, { $set: { language: "english" } });
  assert.match((await validate(ok, { mapping: body2 })).json.problems.join(" "), /invalid language/);
  await MessageTemplate.collection.updateOne({ _id: ok._id }, { $set: { language: "en" } });

  assert.match((await validate(ok, { mapping: { body: { 1: "name" } } })).json.problems.join(" "), /needs 2 variables but 1 is mapped/);
  assert.match((await validate(ok, { mapping: { body: { 1: "name", 2: "city", 3: "email" } } })).json.problems.join(" "), /needs 2 variables but 3 are mapped|does not use/);
  assert.match((await validate(ok, { mapping: { body: { 1: "name", 2: "zodiac" } } })).json.problems.join(" "), /unknown variable "zodiac"/);
  assert.equal((await validate(ok, { mapping: { body: { 1: "name", 2: { static: "Mumbai" } } } })).json.valid, true, "fixed text is a valid mapping");
  assert.equal((await validate(ok, { mapping: {} })).json.valid, false);

  // image header
  const imgTpl = await makeTemplate({ components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Hi {{1}}, enjoy this" }] });
  const map1 = { body: { 1: "name" } };
  assert.match((await validate(imgTpl, { mapping: map1 })).json.problems.join(" "), /image header/);
  const jpeg = await media({ mimeType: "image/jpeg" });
  assert.equal((await validate(imgTpl, { mapping: map1, headerMediaId: String(jpeg._id) })).json.valid, true);
  const pdf = await media({ kind: "document", resourceType: "raw", mimeType: "application/pdf" });
  assert.match((await validate(imgTpl, { mapping: map1, headerMediaId: String(pdf._id) })).json.problems.join(" "), /needs a image, but .* is a document/);
  const webp = await media({ mimeType: "image/webp" });
  assert.match((await validate(imgTpl, { mapping: map1, headerMediaId: String(webp._id) })).json.problems.join(" "), /WebP/);
  const huge = await media({ bytes: 6 * 1024 * 1024 });
  assert.match((await validate(imgTpl, { mapping: map1, headerMediaId: String(huge._id) })).json.problems.join(" "), /5 MB/);
  assert.match((await validate(imgTpl, { mapping: map1, headerMediaId: "64b000000000000000000009" })).json.problems.join(" "), /does not exist/);
  assert.equal((await validate(imgTpl, { mapping: map1, headerMediaId: "nope" })).json.valid, false);
  await Media.updateOne({ _id: jpeg._id }, { $set: { status: "deleting" } });
  assert.equal((await validate(imgTpl, { mapping: map1, headerMediaId: String(jpeg._id) })).json.valid, false, "media being deleted is refused");
  await Media.updateOne({ _id: jpeg._id }, { $set: { status: "active" } });
  // document + video + location + text headers
  const docTpl = await makeTemplate({ components: [{ type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: "Your invoice is attached" }] });
  assert.equal((await validate(docTpl, { mapping: {}, headerMediaId: String(pdf._id) })).json.valid, true);
  assert.match((await validate(docTpl, { mapping: {}, headerMediaId: String(jpeg._id) })).json.problems.join(" "), /needs a document/);
  const vidTpl = await makeTemplate({ components: [{ type: "HEADER", format: "VIDEO" }, { type: "BODY", text: "Watch this now" }] });
  const mp4 = await media({ kind: "video", resourceType: "video", mimeType: "video/mp4" });
  assert.equal((await validate(vidTpl, { mapping: {}, headerMediaId: String(mp4._id) })).json.valid, true);
  const loc = await makeTemplate({ components: [{ type: "HEADER", format: "LOCATION" }, { type: "BODY", text: "Visit us" }] });
  assert.match((await validate(loc, { mapping: {} })).json.problems.join(" "), /location header/);
  const txtHeader = await makeTemplate({ components: [{ type: "HEADER", format: "TEXT", text: "Hello {{1}}" }, { type: "BODY", text: "Welcome to our store" }] });
  assert.match((await validate(txtHeader, { mapping: {} })).json.problems.join(" "), /Header parameter \{\{1\}\} is not mapped/);
  assert.equal((await validate(txtHeader, { mapping: { header: { 1: "name" } } })).json.valid, true);
  assert.ok((await validate(ok, { mapping: body2, headerMediaId: String(jpeg._id) })).json.warnings.some((w) => /no media header/.test(w)));

  // buttons
  const btn = await makeTemplate({ components: [{ type: "BODY", text: "Track your order today" }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Track", url: "https://x.co/{{1}}" }, { type: "QUICK_REPLY", text: "Stop" }, { type: "COPY_CODE", example: "SAVE10" }] }] });
  const p1 = (await validate(btn, { mapping: {} })).json.problems.join(" ");
  assert.match(p1, /Button 1 parameter \{\{1\}\} is not mapped/);
  assert.match(p1, /Button 3 is a copy-code button/);
  const fine = (await validate(btn, { mapping: { buttons: { 0: { 1: "phoneNumber" } } }, couponCode: "SAVE10" })).json;
  assert.equal(fine.valid, true, fine.problems.join("; "));
  assert.equal((await validate(btn, { mapping: { buttons: { 0: { 1: "phoneNumber" } } }, couponCode: "bad code" })).json.valid, false);
  const flow = await makeTemplate({ components: [{ type: "BODY", text: "Open the form" }, { type: "BUTTONS", buttons: [{ type: "FLOW", text: "Open" }] }] });
  assert.match((await validate(flow, { mapping: {} })).json.problems.join(" "), /FLOW, which is not supported/);
  assert.ok((await validate(ok, { mapping: body2, couponCode: "ABC" })).json.warnings.some((w) => /no copy-code button/.test(w)));
  assert.equal((await post("/api/templates/not-an-id/validate", {})).status, 400);
  assert.equal((await post("/api/templates/64b000000000000000000009/validate", {})).status, 400);
});

test("campaigns use approved templates only, and are re-checked before scheduling", async () => {
  await Campaign.deleteMany({});
  const group = await ContactGroup.create({ name: "Campaign groups" });
  const tpl = await makeTemplate();
  const base = { name: "Template campaign", messageType: "template", campaignType: "marketing", targetGroups: [String(group._id)] };
  const create = (body) => post("/api/campaigns", { ...base, ...body });

  const ok = await create({ templateId: String(tpl._id), templateConfig: { mapping: { body: { 1: "name", 2: { static: "20%" } } } } });
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.campaign.status, "draft");
  assert.deepEqual(ok.json.campaign.templateConfig.mapping.body, { 1: "name", 2: { static: "20%" } });

  const noMapping = await create({ templateId: String(tpl._id) });
  assert.equal(noMapping.status, 400);
  assert.match(noMapping.json.error, /needs 2 variables but 0/);
  assert.ok(noMapping.json.details.problems.length >= 1);
  const pending = await makeTemplate({ status: "pending" });
  assert.match((await create({ templateId: String(pending._id), templateConfig: { mapping: { body: { 1: "name", 2: "city" } } } })).json.error, /is pending/);
  assert.equal((await create({ templateId: "nope" })).status, 400);
  assert.equal((await create({ templateId: String(tpl._id), templateConfig: "x" })).status, 400);
  assert.equal((await create({ templateId: String(tpl._id), templateConfig: { mapping: { body: { 1: "name", 2: "city" } }, headerMediaId: "64b000000000000000000009" } })).status, 400);

  const img = await makeTemplate({ components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "Look at this {{1}}" }] });
  const jpeg = await media();
  assert.equal((await create({ templateId: String(img._id), templateConfig: { mapping: { body: { 1: "city" } } } })).status, 400, "image header needs media");
  const withMedia = await create({ templateId: String(img._id), templateConfig: { mapping: { body: { 1: "city" } }, headerMediaId: String(jpeg._id) } });
  assert.equal(withMedia.status, 201, withMedia.text);

  // non-template campaigns are untouched
  assert.equal((await post("/api/campaigns", { name: "Plain text", messageType: "text", messageContent: "Hello" })).status, 201);
  assert.equal((await api("/api/campaigns?limit=10")).json.pagination.total, 3);

  // editing a draft re-validates
  const id = ok.json.campaign._id;
  assert.equal((await api(`/api/campaigns/${id}`, { method: "PATCH", body: { templateId: String(pending._id) } })).status, 400);
  assert.equal((await api(`/api/campaigns/${id}`, { method: "PATCH", body: { name: "Renamed campaign" } })).status, 200);
  assert.equal((await api(`/api/campaigns/${id}`, { method: "PATCH", body: { templateConfig: { mapping: { body: { 1: "name" } } } } })).status, 400);

  // Meta pauses the template later: the campaign can no longer be scheduled or queued
  await assert.rejects(scheduleCampaign(id, new Date(Date.now() + 3_600_000)).then(async () => { await MessageTemplate.updateOne({ _id: tpl._id }, { $set: { status: "paused" } }); return setCampaignStatus(id, "queued"); }), (e) => e.status === 409 && /no longer usable/.test(e.message) && /is paused/.test(e.message));
  await MessageTemplate.updateOne({ _id: tpl._id }, { $set: { status: "approved" } });
  await setCampaignStatus(id, "cancelled");
  await setCampaignStatus(id, "draft");
  await MessageTemplate.updateOne({ _id: tpl._id }, { $set: { status: "paused" } });
  await assert.rejects(scheduleCampaign(id, new Date(Date.now() + 3_600_000)), (e) => e.status === 409 && /no longer usable/.test(e.message));
  await MessageTemplate.updateOne({ _id: tpl._id }, { $set: { status: "approved" } });
  assert.equal((await scheduleCampaign(id, new Date(Date.now() + 3_600_000))).status, "scheduled");
  assert.equal((await api(`/api/campaigns/${id}`)).json.campaign.templateConfig.mapping.body[2].static, "20%");
  assert.ok(await updateCampaign);
});
