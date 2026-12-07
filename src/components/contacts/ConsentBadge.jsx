import StatusBadge from "@/components/common/StatusBadge";

/** One place that decides how consent is shown, so every screen says the same thing. */
export function consentOf(contact) {
  if (contact.status === "blocked") return { label: "Blocked", tone: "danger" };
  if (contact.status === "archived") return { label: "Archived", tone: "neutral" };
  if (contact.whatsappOptIn) return { label: "Opted in", tone: "success" };
  if (contact.optOutAt || contact.status === "unsubscribed") return { label: "Opted out", tone: "danger" };
  return { label: "No consent", tone: "neutral" };
}

export default function ConsentBadge({ contact }) {
  const { label, tone } = consentOf(contact);
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}
