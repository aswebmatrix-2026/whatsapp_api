export const CHART_COLORS = { sent: "#64748b", delivered: "#16a34a", read: "#2563eb", failed: "#dc2626", primary: "#16a34a", grid: "#e5e7eb", axis: "#64748b" };

export const CAMPAIGN_STATUS_META = {
  draft: { label: "Draft", tone: "neutral", color: "#94a3b8" },
  scheduled: { label: "Scheduled", tone: "warning", color: "#f59e0b" },
  queued: { label: "Queued", tone: "info", color: "#38bdf8" },
  running: { label: "Running", tone: "info", color: "#2563eb" },
  paused: { label: "Paused", tone: "warning", color: "#a78bfa" },
  completed: { label: "Completed", tone: "success", color: "#16a34a" },
  failed: { label: "Failed", tone: "danger", color: "#dc2626" },
  cancelled: { label: "Cancelled", tone: "neutral", color: "#64748b" },
};

export const RANGE_OPTIONS = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
];
