# AS WhatsApp Manager

WhatsApp bulk messaging management system built with Next.js (App Router), JavaScript, MongoDB (Mongoose) and plain CSS.

**Built so far:** Phase 1 foundation, Phase 2 admin authentication, Phase 3 MongoDB architecture, Phase 4 live dashboard,
Phase 5 contact management, Phase 6 Cloudinary media library, Phase 7 official WhatsApp Cloud API integration (single test messages + webhook), Phase 8 template management.

**Not built yet:** bulk sending of campaigns, scheduled sending, message log screen, analytics. Campaign *drafts* (template based) can be created; the sidebar items for scheduled, logs and analytics are still placeholders.

## Requirements
- Node.js 20.9+ and npm
- MongoDB 6+ (local or Atlas)
- Cloudinary account (Phase 6) and a Meta WhatsApp Business account (Phase 7)

## Setup

```bash
npm install
cp .env.example .env.local     # then edit .env.local
npm run admin:create           # one time: creates the owner account
npm run dev                    # http://localhost:3000
```

Fill `.env.local`: `MONGODB_URI`, `AUTH_SECRET`, `SETTINGS_ENCRYPTION_KEY`, `ADMIN_NAME/EMAIL/PASSWORD` (first run only), and
`CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET`. Generate secrets with the commands shown inside `.env.example`.
After the admin exists, delete `ADMIN_PASSWORD` from `.env.local`. Production: run `npm run db:indexes` once.

**WhatsApp tokens are NOT put in `.env.local`.** Enter them in the app under *WhatsApp Settings*; they are encrypted in MongoDB.

## Phase 5 - Contacts

- **Contacts** (`/contacts`): add, edit, delete, search (name/phone/email/city), filter (consent, status, group, tag, city), sort, pagination, bulk select, bulk delete with confirmation, detail page with activity history.
- **Import** (`/contacts/import`): CSV or XLSX (max 5 MB / 5,000 rows) -> map columns -> validate -> confirm -> progress -> summary + downloadable error report.
  Detects invalid numbers, duplicates in the file, existing contacts and suppressed numbers. Handles `919876543210`, `+91...`, numbers stored as Excel numbers, scientific notation (rejected, never guessed).
- **Groups** (`/groups`): create, rename, delete safely (contacts are kept; blocked while an active campaign uses it), add/remove contacts, multiple groups per contact, member counts and "can receive campaigns" counts.
- **Consent**: a phone number is never consent. Opt-in is recorded explicitly with a source, date and note; opt-out puts the number on the **suppression list** (`/contacts/suppression`); there is no bulk opt-in. Imports only opt people in when you tick a confirmation. Campaign audiences use one rule (`services/eligibility.js`): active + opted in + never opted out + not suppressed.
- **Message variables**: `{{name}} {{phoneNumber}} {{email}} {{city}}` and any custom field, with fallbacks (`{{city|there}}`). Unknown variables are rejected; Meta template parameters are mapped to contact data and checked (`POST /api/personalization/validate`).

## Phase 6 - Media library (`/media`)

Upload images (JPEG, PNG, WebP), video (MP4, 3GP), audio (AAC, M4A, MP3, AMR, OGG), documents (PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, TXT).
Files go browser -> this server -> Cloudinary; the API secret never reaches the browser. Checks: admin session, same-site request, file **contents** (magic bytes, not just name/type), size limits (image 5 MB, video/audio 16 MB, document 20 MB by default, `MEDIA_MAX_DOCUMENT_MB` up to 100), random Cloudinary ids.
Delete is blocked while an active campaign uses the file and keeps Cloudinary and MongoDB consistent.
**WebP:** WhatsApp cannot send WebP as an image (sticker only), so it is flagged "Not for WhatsApp".
**A Cloudinary URL is not usable by WhatsApp by itself.** The sender uploads the file to WhatsApp once, caches the returned media id (about 29 days) and sends with the id.

## Phase 7 - WhatsApp Cloud API (`/settings/whatsapp`, `/templates`)

1. In Meta (developers.facebook.com): create a Business app, add the WhatsApp product, note **App ID**, **WhatsApp Business Account ID**, **Phone Number ID**, create a permanent System User **access token** (permissions `whatsapp_business_messaging`, `whatsapp_business_management`) and copy the **App Secret** (App settings > Basic).
2. In the app: *WhatsApp Settings*, paste these, **Save**, then **Test connection**.
3. **Webhook** (needed for sent/delivered/read/failed): the page shows your Callback URL (`https://YOUR-DOMAIN/api/webhooks/whatsapp`, set `NEXT_PUBLIC_APP_URL`; Meta requires https, use a tunnel like ngrok while testing). Press *Generate token*, paste URL + token in Meta > WhatsApp > Configuration > Webhook, subscribe to `messages` (and optionally `message_template_status_update`), then press *Subscribe webhooks*.
4. **Templates** page: *Sync from Meta*. Templates are written and approved in Meta.
5. *Send a test message* to a contact who has opted in.

Rules enforced: only opted-in contacts; free-form text only inside the 24-hour window (opened when the contact messages you); otherwise only **approved templates**. An API success is stored as `queued` ("accepted"); it becomes sent/delivered/read only when Meta's webhook says so. Sends are never auto-retried (no duplicate messages). Webhook calls need a valid `X-Hub-Signature-256` (App Secret); raw webhook records never contain message text or names (see Phase 11); replying `STOP` opts a number out. Graph API version defaults to `v25.0` (`WHATSAPP_API_VERSION`, or set in the app); Meta retires old versions, check the changelog.

## Phase 8 - Template management (`/templates`)

- **Dashboard**: total, approved, pending, rejected, paused (click a card to filter), plus local drafts and disabled counts.
- **Listing**: name, category, language, status, Meta template ID, last updated; search and filters (status, category, language); preview, edit, submit, refresh status, delete (drafts only).
- **Sync from Meta**: adds new templates, refreshes statuses and content, marks templates deleted in Meta as *disabled* (never silently deleted), never touches local drafts, shows every status change, and remembers the last result (including API errors).
- **Preview**: header (text, image, video, document), body, footer, buttons, with a variable preview using sample values.
- **Builder** (`/templates/new`): name, category (Marketing/Utility), language, header type, body with `{{1}}` variables and examples, footer, buttons (quick reply, link, call, copy code). Live checks follow Meta's rules (numbered variables, limits, button rules). Saving creates a **local draft** that is never approved.
- **Submit to Meta**: sends the draft with `POST /{business-account-id}/message_templates`. Image/video/document headers upload the example file through Meta's Resumable Upload API (needs the **Meta App ID** in WhatsApp Settings). The template is stored as **pending** with Meta's template ID, even if Meta answers "approved" instantly: only a later sync, status refresh or webhook can set approved. If Meta refuses, you see Meta's reason and the template stays an editable draft.
- **Campaign integration**: `/campaigns/create` saves a campaign draft that uses an **approved** template. The server checks template status, language, number of variables, header parameters (text variable or a correct image/video/document) and button parameters (link variables, copy-code value, unsupported button types are refused). Warnings show contacts that lack data for a variable. The check runs again before a campaign can be scheduled or queued, because Meta can pause a template at any time.
- Meta decides approval. Templates must still follow WhatsApp's commerce and business policies.

## Phase 9 - Bulk campaign engine (`/campaigns`)

Create a campaign, review exactly who will receive it, confirm, and watch it send. Uses only the official Meta WhatsApp Cloud API.

**Flow:** `Create campaign` saves a draft -> the draft page shows the preview (message, media, template, eligible / invalid / excluded counts, excluded people with reasons, your Meta account limits) -> final confirmation (needs the exact count you saw; refused with 409 if the audience changed) -> queue -> worker.

**Run the worker:** `npm run worker` (see Phase 10). The web server never sends messages. It is safe to run several workers; each campaign has a lease and each recipient is claimed atomically.

**Files (`src/services/campaigns/`):** `campaignController.js` (start / pause / resume / cancel / progress), `campaignQueue.js` (MongoDB queue), `campaignProcessor.js` (concurrency, pacing, limits), `messageDispatcher.js` (the only code that talks to Meta), `retryManager.js` (error classification, backoff, crash recovery), plus `recipientSelection.js`, `campaignPreview.js`, `campaignLimits.js`, `campaignWorker.js`.

**Recipient statuses:** `queued -> sending -> submitted -> sent -> delivered -> read`, plus `failed`, `cancelled`, `excluded`, `unconfirmed`. `submitted` only means the API accepted the request. `sent / delivered / read` come only from Meta's status webhooks.

**Reliability rules**
- One row per person per campaign (unique index). Every claim gets a `sendToken`; only its owner can record a result.
- `submitStartedAt` is written *before* the request to Meta. A timeout, dropped connection, 5xx without an error body, or a worker crash after that point makes the recipient `unconfirmed`. It is **never retried automatically**, because the first request may have been accepted.
- Every message carries `biz_opaque_callback_data` = `cr:<recipientId>`. If Meta reports on a message whose API response we lost, the status webhook repairs the recipient. If it was not echoed back in your account, unconfirmed messages stay visible for a human decision (mark failed, or resend after accepting the duplicate risk).
- Retries only happen when Meta *answered* with a temporary error (rate limit, maintenance, server error): exponential backoff with jitter, honouring `Retry-After`. A rate-limit answer also slows the whole campaign.
- Problems that would hit every recipient (bad token, billing, locked account, paused template, spam rate limit) pause the campaign instead of failing contact after contact. Several unclear answers in a row also pause it.
- Pause / cancel are noticed between messages. A message already being submitted finishes.

**Limits:** there is no built-in "safe" messages per second. Defaults (1 parallel, 1000 ms gap, 4 attempts) are conservative placeholders; set per campaign. The preview reads your messaging limit, throughput level and quality rating from Meta, and sending waits when the daily limit (Meta's, or your own override) is reached. This app only sees its own sends, so keep a margin if you also send from elsewhere.

**Free-form text/media campaigns** only reach contacts who messaged you in the last 24 hours; use a template for everyone else.

**Testing before production:** use a WhatsApp *test number* and add 2-5 of your own phone numbers to its allowed recipients list. Send a small campaign, then check that webhooks move the rows to delivered / read. Test numbers are not subject to the same limits as production, so also test pacing with a small real batch.

## Phase 10 - Scheduling and the local worker processes

A campaign is never sent by a web request. Three separate processes run side by side:

| Terminal | Command | What it does |
|---|---|---|
| 1 | `npm run dev` | the web app (use `npm run build && npm start` for a production-like run) |
| 2 | `npm run scheduler` | at the scheduled time moves a campaign from *scheduled* to *queued*. Never sends a message. |
| 3 | `npm run worker` | sends *queued* campaigns (Phase 9 engine) |

Prerequisites: MongoDB running locally and `.env.local` filled in (the two workers read the same file). Start the scheduler and the worker once; they keep polling (every 5 s by default). `Ctrl+C` stops a worker gracefully: it finishes the message being submitted, hands its campaign back and exits with code 0. Closing the scheduler or the worker loses nothing; on the next start unfinished work is picked up.

**Scheduling:** on a campaign's preview screen choose *Schedule for later*, a date, a time and a timezone, then confirm. The recipient list is frozen at confirmation. Open **Scheduled Campaigns** to see upcoming / started / failed / cancelled schedules, **Edit time** while a schedule is still waiting, or **Cancel**. Pause holds a scheduled campaign (it never starts early); Resume re-arms it, or sends it if the time has passed meanwhile.

**Timezones:** every send time is stored as a UTC instant. The timezone and the wall-clock time you typed are saved only to show them back. Times are displayed in `APP_TIMEZONE` (default `Asia/Kolkata`) and the screens also show UTC. A wall-clock time that does not exist (daylight-saving gap) is refused; for the repeated hour the earlier one is used.

**Job records (`ScheduledCampaign`):** `pending -> processing -> completed`, or `failed` / `cancelled`. One job per campaign (unique index).
- *Claiming:* one atomic update, with a lease (60 s). Several schedulers can run; a campaign starts once. The move to *queued* is conditional on the campaign still being *scheduled*.
- *Never early:* the job is claimed only when `scheduledFor <= now`, the campaign worker ignores *scheduled* campaigns, and it also refuses any campaign whose send time is still in the future.
- *Recovery:* a job left in *processing* after its lease expired goes back to pending. Stuck campaigns (`running` with an expired lease) and messages stuck in *sending* are recovered by the campaign worker (see Phase 9 for why those become *unconfirmed* instead of being resent).
- *Retry policy:* if starting a campaign fails for a temporary reason, the job is retried with exponential backoff (5 s, 10 s, ...), at most 3 attempts, then it is *failed* with the reason and an activity entry. The campaign stays *scheduled* so it can be rescheduled.

**Heartbeat and errors:** each worker writes a heartbeat every few seconds; the app shows a warning on the campaign, preview and Scheduled Campaigns screens when the scheduler or the campaign worker is not running. Errors are printed with a timestamp and recorded in the Activity log (once a minute per message); after repeated failures a worker waits longer (up to 60 s) instead of hammering the database.

**Tests:** `npm test` includes the `scheduling` suite, which starts real worker processes, kills one with SIGKILL mid-campaign, restarts it, and checks nobody is messaged twice.

## Phase 11 - Webhooks, event log and inbox (`/webhooks`, `/inbox`)

**Endpoints:** `GET /api/webhooks/whatsapp` (Meta verification: `hub.mode`, `hub.verify_token`, `hub.challenge`) and `POST /api/webhooks/whatsapp` (events). POST reads the raw body, checks `X-Hub-Signature-256` against the App Secret with a constant-time comparison, and only then parses JSON. Invalid signatures get 401 and nothing is stored.

**Statuses:** `sent`, `delivered`, `read` and `failed` update `MessageLog`, `CampaignRecipient` and the campaign counters. Statuses only move forward, so a late or repeated status cannot undo a newer one.

**Incoming messages:** stored in `MessageLog` with sender number, message id, type, time, text or caption (up to 4096 characters), button and list replies, reaction emoji, reply context (`contextMessageId`) and media details (media id, MIME type, filename). Media files are not downloaded.

**Raw webhook records** (`WebhookEvent`) keep the payload with message text and profile names removed. They also keep a summary of each status and message (ids, numbers, statuses, times) for the event log.

**Deduplication and retries:** each delivery is identified by the SHA-256 of its exact body. A delivery is claimed before it is processed, so two workers cannot apply it at once. If processing fails, the endpoint returns 500 and Meta resends the payload. A repeat of a finished delivery is acknowledged without reprocessing. After 5 failed attempts the failure is recorded and acknowledged, so it is not retried forever.

**Event log** (`/webhooks`): every delivery with event type, message id, contact number, event time, item count, processing status (processed, processing, will retry, failed), attempts, error details and a detail view with the redacted payload. Filter by status, event type, number or message id. Admin only.

**Inbox** (`/inbox`): incoming messages, newest first. Each message says whether it can be answered and, if not, why. Replies go through the same send path as every other message, so they require an opted-in, active, unsuppressed contact who messaged within the last 24 hours. Replies are plain text, at most 4096 characters.

**Setting up a public HTTPS address for local testing.** Meta only sends webhooks to HTTPS addresses, so expose your local app through a tunnel:

1. Start the app: `npm run dev` (port 3000).
2. In a second terminal, start a tunnel:
   - ngrok: `ngrok http 3000`
   - Cloudflare: `cloudflared tunnel --url http://localhost:3000`
   Copy the `https://...` address it prints. Free tunnel addresses change each time you restart the tunnel, so update the callback URL in Meta when that happens.
3. Set `NEXT_PUBLIC_APP_URL=https://<your-tunnel>` in `.env.local` and restart the app. WhatsApp Settings then shows the full callback URL.
4. In WhatsApp Settings, save the App Secret, press *Generate token*, and copy the verify token.
5. In Meta (developers.facebook.com), open your app, then WhatsApp > Configuration > Webhook > Edit. Paste the callback URL and verify token, press *Verify and save*, and subscribe to `messages` and `message_template_status_update`.
6. Press *Subscribe webhooks* in the app, then send a message to your business number. It should appear in `/inbox` and `/webhooks` within a few seconds.

Keep the verify token and App Secret private. Meta uses the verify token only to confirm the callback, and events are accepted only when signed with the App Secret.

**After upgrading from Phase 10,** run `npm run db:indexes`. The new indexes (for example on `items.phoneNumber` and `eventType`) are not created automatically in production.

## Authentication (Phase 2)
bcrypt passwords, signed session cookie (HTTP-only, SameSite=Lax, Secure in production), server-side sessions revoked on logout/password change, login rate limiting, CSRF checks, proxy + layout + API guards. Details in `src/lib/auth`.

## Tests

`npm test` runs every suite including `campaigns` (queue, retries, ambiguous outcomes, crash recovery, pause/cancel, daily limit, webhooks). `npm run test:campaigns` needs `MONGODB_TEST_URI` (database name must contain "test").

```bash
npm run test:all      # starts a test database connection, fake Meta + fake Cloudinary, the app, then runs all 7 suites
```
Needs MongoDB running. Uses `MONGODB_TEST_URI` (default `mongodb://127.0.0.1:27017/aswm_test`, **dropped during tests**) and random test-only secrets; your real accounts are never contacted.
Suites: `db` (models/services), `auth`, `dashboard`, `contacts`, `media`, `whatsapp`, `webhooks`, `templates`, `campaigns`, `scheduling`. `npm run test:webhooks` runs the Phase 11 suite on its own. Real Cloudinary and Meta can only be verified by you with your own accounts (checklist below).

## Manual checklist with your real accounts
1. Upload a JPEG, a PDF and an MP4 in *Media Library*; open the previews; delete one.
2. *WhatsApp Settings*: Save, **Test connection** shows all green (webhook step may warn until subscribed).
3. Add yourself as a contact, record opt-in, send a **template** test. Confirm it arrives on your phone and the message turns sent/delivered/read after the webhook.
4. Message your business number from your phone, then send a **text** test (24-hour window).
5. Reply `STOP` from your phone: the contact becomes opted out and appears in the suppression list.

## Useful commands
`npm run seed:demo` / `seed:demo:remove` (demo records for the dashboard), `npm run admin:reset-password`, `npm run db:indexes`.
#   w h a t s a p p - a p i  
 "# whatsapp_api" 
"# whatsapp_api" 
