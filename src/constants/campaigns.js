import { EXCLUDE_REASON_LABELS } from "@/lib/campaigns/constants";

export { EXCLUDE_REASON_LABELS };

/** Labels and badge tones for each recipient status (see lib/campaigns/constants.js for the lifecycle). */
export const RECIPIENT_STATUS_META = {
  pending: { label: "Pending", tone: "neutral", hint: "Waiting (legacy)" },
  queued: { label: "Queued", tone: "neutral", hint: "Waiting in the queue" },
  sending: { label: "Sending", tone: "info", hint: "Being submitted to Meta right now" },
  submitted: { label: "Submitted", tone: "info", hint: "Accepted by the WhatsApp API. This is not a delivery confirmation." },
  sent: { label: "Sent", tone: "info", hint: "WhatsApp reports it left their servers" },
  delivered: { label: "Delivered", tone: "success", hint: "Reached the phone" },
  read: { label: "Read", tone: "success", hint: "Opened by the contact" },
  failed: { label: "Failed", tone: "danger", hint: "Not delivered" },
  cancelled: { label: "Cancelled", tone: "neutral", hint: "Removed from the queue before sending" },
  excluded: { label: "Excluded", tone: "warning", hint: "Not eligible to receive this campaign" },
  unconfirmed: { label: "Unconfirmed", tone: "warning", hint: "Outcome unknown. It may or may not have been accepted. Not retried automatically." },
  skipped: { label: "Skipped", tone: "warning", hint: "Skipped (legacy)" },
};

export const RECIPIENT_FILTERS = ["queued", "sending", "submitted", "sent", "delivered", "read", "failed", "unconfirmed", "excluded", "cancelled"];
