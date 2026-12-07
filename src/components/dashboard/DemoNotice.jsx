import { Info } from "lucide-react";
import "./DemoNotice.css";

/** Shown only when the database contains records created by `npm run seed:demo`. */
export default function DemoNotice() {
  return (
    <div className="demo-notice" role="note">
      <Info size={18} aria-hidden="true" />
      <p>
        <strong>Demo records are included.</strong> Items named “[DEMO]” are sample data created by the seed script, not real WhatsApp activity.
        Remove them with <code>npm run seed:demo:remove</code>.
      </p>
    </div>
  );
}
