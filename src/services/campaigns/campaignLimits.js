import { connectDB } from "../../lib/db/connect.js";
import { badRequest } from "../../lib/errors.js";
import { SETTING_BOUNDS, SETTING_DEFAULTS } from "../../lib/campaigns/constants.js";
import { Campaign, CampaignRecipient } from "../../models/index.js";
import { deleteSetting, getSetting, setSetting } from "../settingsService.js";
import { loadCredentials } from "../whatsapp/credentials.js";
import { graphRequest } from "../whatsapp/whatsappClient.js";

/**
 * Limits and speed settings.
 *
 * There is NO universal "safe messages per second". What is safe depends on the Meta account: its messaging limit tier,
 * its quality rating, its throughput level and the template. So:
 *   - the starting speed below is a conservative placeholder that the admin tunes per campaign,
 *   - the engine slows itself down when Meta answers with rate-limit errors,
 *   - the account's real limits are READ from Meta (below) and shown before a campaign starts.
 */

const KEY_DAILY_CAP = "campaign.daily_cap";

function envInt(name, fallback, bounds) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= bounds.min && value <= bounds.max ? value : fallback;
}

/** Account-wide defaults: environment variables (CAMPAIGN_DEFAULT_*) over the built-in starting values. */
export function defaultSettings() {
  return {
    concurrency: envInt("CAMPAIGN_DEFAULT_CONCURRENCY", SETTING_DEFAULTS.concurrency, SETTING_BOUNDS.concurrency),
    pacingMs: envInt("CAMPAIGN_DEFAULT_PACING_MS", SETTING_DEFAULTS.pacingMs, SETTING_BOUNDS.pacingMs),
    maxAttempts: envInt("CAMPAIGN_DEFAULT_MAX_ATTEMPTS", SETTING_DEFAULTS.maxAttempts, SETTING_BOUNDS.maxAttempts),
  };
}

/** Retry backoff: base * 2^(attempt-1), capped. Environment-tunable so tests can run fast. */
export function backoffSettings() {
  return { baseMs: Number(process.env.CAMPAIGN_BACKOFF_BASE_MS) || 2000, maxMs: Number(process.env.CAMPAIGN_BACKOFF_MAX_MS) || 15 * 60_000 };
}

/** Effective settings for one campaign: its own overrides on top of the account defaults, always inside the hard bounds. */
export function resolveSettings(campaign) {
  const defaults = defaultSettings();
  const own = campaign?.settings || {};
  const out = {};
  for (const [key, bounds] of Object.entries(SETTING_BOUNDS)) {
    const value = Number.isInteger(own[key]) ? own[key] : defaults[key];
    out[key] = Math.min(bounds.max, Math.max(bounds.min, value));
  }
  return out;
}

// ---------------------------------------------------------------------------
// What Meta says about this phone number
// ---------------------------------------------------------------------------

/** "TIER_250" -> 250, "TIER_1K" -> 1000, "TIER_UNLIMITED" -> unlimited, plain numbers are accepted too. Unknown shapes are reported, never guessed. */
export function parseMessagingLimit(raw) {
  if (raw === undefined || raw === null || raw === "") return { raw: null, max: null, unlimited: false, known: false };
  const text = String(raw).trim().toUpperCase();
  if (/^\d+$/.test(text)) return { raw: text, max: Number(text), unlimited: false, known: true };
  if (text.includes("UNLIMITED")) return { raw: text, max: null, unlimited: true, known: true };
  const match = /^TIER_(\d+)(K|M)?$/.exec(text);
  if (match) return { raw: text, max: Number(match[1]) * (match[2] === "K" ? 1000 : match[2] === "M" ? 1_000_000 : 1), unlimited: false, known: true };
  return { raw: text, max: null, unlimited: false, known: false };
}

const cache = (globalThis.__campaignLimitsCache ??= { at: 0, value: null });
const CACHE_MS = 5 * 60_000;

/**
 * Reads the phone number's messaging limit, throughput level and quality rating from Meta (cached for 5 minutes).
 * Never throws: when Meta cannot be asked, `available` is false and the reason is given. Test numbers may not report limits.
 */
export async function fetchAccountLimits({ force = false } = {}) {
  if (!force && cache.value && Date.now() - cache.at < CACHE_MS) return cache.value;
  const result = { available: false, fetchedAt: new Date().toISOString(), messagingLimit: parseMessagingLimit(null), throughputLevel: null, qualityRating: null, errors: [] };
  try {
    const credentials = await loadCredentials();
    // One field per request: if Meta refuses one field (older API version, test number), the others still work.
    for (const field of ["whatsapp_business_manager_messaging_limit", "throughput", "quality_rating"]) {
      try {
        const data = await graphRequest({ credentials, method: "GET", path: credentials.phoneNumberId, query: { fields: field } });
        result.available = true;
        if (field === "whatsapp_business_manager_messaging_limit") result.messagingLimit = parseMessagingLimit(data?.[field]);
        if (field === "throughput") result.throughputLevel = data?.throughput?.level ?? null;
        if (field === "quality_rating") result.qualityRating = data?.quality_rating ?? null;
      } catch (error) {
        result.errors.push(`${field}: ${error.message}`);
      }
    }
  } catch (error) {
    result.errors.push(error.message);
  }
  cache.at = Date.now();
  cache.value = result;
  return result;
}

export const clearLimitsCache = () => {
  cache.at = 0;
  cache.value = null;
};

// ---------------------------------------------------------------------------
// Daily messaging limit (unique people messaged with templates in a moving 24 hours)
// ---------------------------------------------------------------------------

export async function getManualDailyCap() {
  const value = await getSetting(KEY_DAILY_CAP);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/** Sets (or clears, with null) the daily cap the admin wants enforced instead of / in addition to what Meta reports. */
export async function setManualDailyCap(value, adminId = null) {
  if (value === null || value === undefined || value === "") {
    await deleteSetting(KEY_DAILY_CAP);
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw badRequest("The daily limit must be a whole number from 1 to 10,000,000", { dailyCap: "Whole number, at least 1" });
  await setSetting(KEY_DAILY_CAP, n, adminId);
  return n;
}

/** The cap the engine enforces: the admin's manual value, otherwise what Meta reports for the account, otherwise none. */
export async function effectiveDailyCap({ limits } = {}) {
  const manual = await getManualDailyCap();
  if (manual) return { cap: manual, source: "manual" };
  const account = limits ?? (await fetchAccountLimits());
  if (account.messagingLimit?.known && account.messagingLimit.max) return { cap: account.messagingLimit.max, source: "meta" };
  return { cap: null, source: null };
}

const DAY = 86_400_000;

/**
 * Template messages accepted by the API to distinct people in the last 24 hours, by THIS app. Meta counts per business portfolio,
 * so messages sent from elsewhere are invisible here: treat this as a lower bound and keep a margin.
 */
export async function dailyUsage(now = Date.now()) {
  await connectDB();
  const since = new Date(now - DAY);
  const templateCampaigns = await Campaign.find({ messageType: "template" }).distinct("_id");
  if (!templateCampaigns.length) return { used: 0, oldest: null };
  const [rows, oldest] = await Promise.all([
    CampaignRecipient.aggregate([{ $match: { campaignId: { $in: templateCampaigns }, submittedAt: { $gte: since } } }, { $group: { _id: "$phoneNumber" } }, { $count: "n" }]),
    CampaignRecipient.findOne({ campaignId: { $in: templateCampaigns }, submittedAt: { $gte: since } }).sort({ submittedAt: 1 }).select("submittedAt").lean(),
  ]);
  return { used: rows[0]?.n ?? 0, oldest: oldest?.submittedAt ?? null };
}

/** { cap, source, used, headroom, resumeAt } - headroom is null when no cap applies. resumeAt is when the oldest send leaves the 24-hour window. */
export async function dailyHeadroom({ now = Date.now(), limits } = {}) {
  const { cap, source } = await effectiveDailyCap({ limits });
  if (!cap) return { cap: null, source: null, used: null, headroom: null, resumeAt: null };
  const { used, oldest } = await dailyUsage(now);
  const headroom = Math.max(0, cap - used);
  return { cap, source, used, headroom, resumeAt: headroom === 0 && oldest ? new Date(new Date(oldest).getTime() + DAY + 60_000) : null };
}
