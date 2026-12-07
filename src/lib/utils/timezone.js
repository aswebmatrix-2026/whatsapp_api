/**
 * Timezone helpers shared by the server, the workers and the browser (no Node-only imports).
 *
 * RULE: every schedule is stored as a UTC instant (a Date). The wall-clock time the admin typed and the IANA timezone are kept
 * next to it only so the screen can show what was entered. Nothing ever compares local strings.
 */
export const DEFAULT_DISPLAY_TIMEZONE = "Asia/Kolkata";

/** Offered in the schedule picker. Any valid IANA name is accepted by the API. */
export const COMMON_TIMEZONES = ["Asia/Kolkata", "UTC", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney"];

export function isValidTimezone(zone) {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The timezone used to DISPLAY times (APP_TIMEZONE on the server, Asia/Kolkata unless configured). */
export function displayTimezone() {
  const configured = typeof process !== "undefined" ? process.env?.APP_TIMEZONE : undefined;
  return isValidTimezone(configured) ? configured : DEFAULT_DISPLAY_TIMEZONE;
}

const partsIn = (date, timeZone) =>
  Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date).map((p) => [p.type, p.value]));

/** Offset of `timeZone` from UTC, in ms, at a given instant. */
function offsetMs(date, timeZone) {
  const p = partsIn(date, timeZone);
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/**
 * "2026-12-10T10:00" read as wall-clock time in `timeZone` -> the UTC instant.
 * Returns null when the text is not a valid date, or when that wall-clock time does not exist
 * (the hour skipped by a daylight-saving change). For an ambiguous time (the repeated hour) the earlier instant is used.
 */
export function localToUtc(local, timeZone) {
  const m = LOCAL.exec(String(local ?? ""));
  if (!m || !isValidTimezone(timeZone)) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h) return null;
  let utc = new Date(wall - offsetMs(new Date(wall), timeZone));
  const corrected = new Date(wall - offsetMs(utc, timeZone));
  if (corrected.getTime() !== utc.getTime()) utc = corrected;
  const back = partsIn(utc, timeZone);
  const same = +back.year === y && +back.month === mo && +back.day === d && +back.hour === h && +back.minute === mi;
  return same ? utc : null;
}

/** A UTC instant as "2026-12-10T10:00" in `timeZone` (the value a datetime-local input expects). */
export function utcToLocalInput(date, timeZone) {
  const p = partsIn(new Date(date), timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** "10 Dec 2026, 10:00 am IST" style text for any instant in any zone. */
export function formatInZone(date, timeZone, { withZone = true } = {}) {
  if (!date) return "";
  return new Intl.DateTimeFormat("en-IN", { timeZone, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true, ...(withZone ? { timeZoneName: "short" } : {}) }).format(new Date(date));
}
