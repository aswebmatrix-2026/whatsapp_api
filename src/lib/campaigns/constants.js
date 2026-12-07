/**
 * Campaign engine constants. Pure data (no imports) so models, services and the browser can all use it.
 *
 * Recipient lifecycle (one row per contact per campaign):
 *
 *   queued ──claim──> sending ──Meta accepted──> submitted ──webhook──> sent ──> delivered ──> read
 *      ^                 │                           │
 *      │                 ├─ Meta refused ───────────> failed
 *      └─ retryable ─────┤
 *                        └─ outcome unknown (timeout, crash) ──> unconfirmed   (NEVER retried automatically)
 *
 *   excluded   : not eligible (invalid number, opted out, suppressed, blocked, missing data, outside 24h window ...)
 *   cancelled  : removed from the queue before it was sent
 *   pending/skipped : legacy values from Phase 5; still readable.
 *
 * "submitted" means Meta's API accepted the request and returned a message id. It is NOT a delivery confirmation.
 */
export const RECIPIENT_STATUSES = ["pending", "queued", "sending", "submitted", "sent", "delivered", "read", "failed", "cancelled", "excluded", "unconfirmed", "skipped"];

/** Order of the forward-only part of the lifecycle. A webhook may only move a recipient to a HIGHER rank. */
export const STATUS_RANK = { pending: 0, queued: 1, sending: 2, unconfirmed: 2, submitted: 3, sent: 4, delivered: 5, read: 6 };

export const EXCLUDE_REASONS = ["invalid_phone", "not_opted_in", "opted_out", "suppressed", "blocked", "inactive", "archived", "unsubscribed", "outside_window", "missing_data", "duplicate_phone", "not_found", "became_ineligible"];

export const EXCLUDE_REASON_LABELS = {
  invalid_phone: "Invalid phone number",
  not_opted_in: "Has not opted in",
  opted_out: "Opted out",
  suppressed: "On the suppression list",
  blocked: "Blocked contact",
  inactive: "Inactive contact",
  archived: "Archived contact",
  unsubscribed: "Unsubscribed contact",
  outside_window: "Outside the 24-hour window (free-form messages only)",
  missing_data: "Missing data for a template variable",
  duplicate_phone: "Duplicate phone number",
  not_found: "Contact no longer exists",
  became_ineligible: "Became ineligible before sending",
};

/**
 * Hard bounds for the per-campaign settings. These are validation limits, NOT recommended speeds.
 * The right speed depends on the Meta account (quality, messaging limit, throughput) and is tuned by the admin.
 */
export const SETTING_BOUNDS = {
  concurrency: { min: 1, max: 50 },
  pacingMs: { min: 0, max: 60_000 },
  maxAttempts: { min: 1, max: 8 },
};

/** Conservative STARTING values. They are not Meta recommendations; override per campaign or with CAMPAIGN_DEFAULT_* env vars. */
export const SETTING_DEFAULTS = { concurrency: 1, pacingMs: 1000, maxAttempts: 4 };

/** After this many failures in a row (no success between them) the campaign pauses itself so a systemic problem is not repeated for every contact. */
export const HARD_FAILURE_PAUSE_AFTER = 15;
/** After this many ambiguous outcomes (timeouts) in a row the campaign pauses: the network or Meta is unhealthy. */
export const AMBIGUOUS_PAUSE_AFTER = 3;

export const CAMPAIGN_ACTIVE_STATUSES = ["scheduled", "queued", "running", "paused"];

/** Recipient statuses grouped the way the UI and statistics talk about them. */
export const IN_FLIGHT_STATUSES = ["queued", "sending", "pending"];
export const ACCEPTED_STATUSES = ["submitted", "sent", "delivered", "read"];
export const EXCLUDED_STATUSES = ["excluded", "skipped"];
