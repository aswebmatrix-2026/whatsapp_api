/**
 * Timezone-aware date ranges for dashboard filters.
 * Ranges are [start, end) in UTC. Day buckets follow APP_TIMEZONE so "today" means the
 * admin's local day, not the server's.
 */
export const DEFAULT_TIMEZONE = "Asia/Kolkata";
export const RANGE_PRESETS = { today: 1, "7d": 7, "30d": 30, "90d": 90 };
const MAX_CUSTOM_DAYS = 366;
const DAY_MS = 86_400_000;

export function getTimezone() {
  const tz = process.env.APP_TIMEZONE || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** Offset (ms) of `timeZone` from UTC at a given instant. */
function tzOffsetMs(date, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** "2026-11-22" -> UTC Date of local midnight in `timeZone`. */
export function localMidnightToUtc(ymd, timeZone) {
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  return new Date(guess.getTime() - tzOffsetMs(guess, timeZone));
}

export function toYmd(date, timeZone) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function addDaysYmd(ymd, days) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const isValidYmd = (value) => YMD.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

/**
 * @param {{range?: string, from?: string, to?: string}} params
 * @returns {{ start: Date, end: Date, bucket: 'hour'|'day', keys: string[], timezone: string, range: string, from: string, to: string }}
 * @throws Error with a user-friendly message for invalid input
 */
export function resolveRange({ range = "30d", from, to } = {}, now = new Date()) {
  const timezone = getTimezone();
  const today = toYmd(now, timezone);
  let fromYmd;
  let toYmdInclusive;

  if (range === "custom") {
    if (!from || !to || !isValidYmd(from) || !isValidYmd(to)) throw new Error("Choose a valid start and end date (YYYY-MM-DD)");
    if (from > to) throw new Error("Start date must be on or before the end date");
    fromYmd = from;
    toYmdInclusive = to;
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
    if (days > MAX_CUSTOM_DAYS) throw new Error(`Date range cannot be longer than ${MAX_CUSTOM_DAYS} days`);
  } else if (RANGE_PRESETS[range]) {
    toYmdInclusive = today;
    fromYmd = addDaysYmd(today, -(RANGE_PRESETS[range] - 1));
  } else {
    throw new Error("Unknown date range");
  }

  const start = localMidnightToUtc(fromYmd, timezone);
  const end = localMidnightToUtc(addDaysYmd(toYmdInclusive, 1), timezone);
  const singleDay = fromYmd === toYmdInclusive;

  let keys;
  if (singleDay) {
    keys = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
  } else {
    keys = [];
    for (let day = fromYmd; day <= toYmdInclusive; day = addDaysYmd(day, 1)) keys.push(day);
  }

  return { start, end, bucket: singleDay ? "hour" : "day", keys, timezone, range, from: fromYmd, to: toYmdInclusive };
}
