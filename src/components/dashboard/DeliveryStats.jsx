import { formatNumber } from "@/lib/utils/format";
import { CHART_COLORS } from "@/constants/dashboard";
import "./DeliveryStats.css";

/** Progress bars built from real counts. `cards` and `delivery` come from /api/dashboard/stats. */
export default function DeliveryStats({ cards, delivery }) {
  const rows = [
    { label: "Delivery rate", value: delivery.deliveryRate, detail: `${formatNumber(cards.messagesDelivered)} of ${formatNumber(cards.messagesSent)} sent`, color: CHART_COLORS.delivered },
    { label: "Read rate", value: delivery.readRate, detail: `${formatNumber(cards.messagesRead)} of ${formatNumber(cards.messagesDelivered)} delivered`, color: CHART_COLORS.read },
    { label: "Failure rate", value: delivery.failureRate, detail: `${formatNumber(cards.messagesFailed)} failed`, color: CHART_COLORS.failed },
  ];
  return (
    <ul className="delivery-stats">
      {rows.map((row) => (
        <li key={row.label} className="delivery-stats__row">
          <div className="delivery-stats__head"><span>{row.label}</span><strong>{row.value}%</strong></div>
          <div className="delivery-stats__track" role="progressbar" aria-label={row.label} aria-valuenow={row.value} aria-valuemin={0} aria-valuemax={100}>
            <div className="delivery-stats__fill" style={{ width: `${Math.min(100, row.value)}%`, background: row.color }} />
          </div>
          <p className="delivery-stats__detail">{row.detail}</p>
        </li>
      ))}
    </ul>
  );
}
