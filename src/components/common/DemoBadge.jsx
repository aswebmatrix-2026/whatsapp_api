import { FlaskConical } from "lucide-react";
import "./DemoBadge.css";

/** Marks any block that shows placeholder data, never real WhatsApp statistics. */
export default function DemoBadge({ label = "Demo data" }) {
  return (
    <span className="demo-badge">
      <FlaskConical size={13} aria-hidden="true" />
      {label}
    </span>
  );
}
