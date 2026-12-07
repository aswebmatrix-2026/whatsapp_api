const numberFormatter = new Intl.NumberFormat("en-IN");

/** 12480 => "12,480" (Indian digit grouping). */
export function formatNumber(value) {
  return numberFormatter.format(value ?? 0);
}

/** Returns a percentage string, e.g. percent(45, 50) => "90.0%". Safe for 0 totals. */
export function percent(part, total, digits = 1) {
  if (!total) return "0%";
  return `${((part / total) * 100).toFixed(digits)}%`;
}

const dateTimeFormatter = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export function formatDateTime(value) {
  return value ? dateTimeFormatter.format(new Date(value)) : "Never";
}

/** "2 hours ago", "Yesterday", "3 days ago". Future dates become "in 2 days". */
export function timeAgo(value, now = Date.now()) {
  const diff = new Date(value).getTime() - now;
  const abs = Math.abs(diff);
  const units = [["day", 86_400_000], ["hour", 3_600_000], ["minute", 60_000]];
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [unit, ms] of units) {
    if (abs >= ms) return rtf.format(Math.round(diff / ms), unit);
  }
  return "Just now";
}

/** Chart axis label for a bucket key: "2026-11-22" -> "22 Nov", "09" -> "9 AM". */
export function bucketLabel(key, bucket) {
  if (bucket === "hour") {
    const hour = Number(key);
    return `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
  }
  return new Date(`${key}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}
