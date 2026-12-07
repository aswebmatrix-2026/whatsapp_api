import { CAMPAIGN_STATUS_META } from "@/constants/dashboard";
import StatusBadge from "@/components/common/StatusBadge";
import { formatNumber, timeAgo } from "@/lib/utils/format";
import "./RecentCampaigns.css";

export default function RecentCampaigns({ campaigns }) {
  return (
    <div className="recent-campaigns__scroll">
      <table className="recent-campaigns__table">
        <caption className="sr-only">Most recent campaigns</caption>
        <thead>
          <tr>
            <th scope="col">Campaign</th>
            <th scope="col">Status</th>
            <th scope="col" className="is-numeric">Recipients</th>
            <th scope="col" className="is-numeric">Sent</th>
            <th scope="col" className="is-numeric">Delivered</th>
            <th scope="col" className="is-numeric">Failed</th>
            <th scope="col">Created</th>
          </tr>
        </thead>
        <tbody>
          {campaigns.map((c) => {
            const meta = CAMPAIGN_STATUS_META[c.status] ?? { label: c.status, tone: "neutral" };
            return (
              <tr key={c.id}>
                <th scope="row" className="recent-campaigns__name">{c.name}</th>
                <td><StatusBadge tone={meta.tone}>{meta.label}</StatusBadge></td>
                <td className="is-numeric">{formatNumber(c.recipients)}</td>
                <td className="is-numeric">{formatNumber(c.sent)}</td>
                <td className="is-numeric">{formatNumber(c.delivered)}</td>
                <td className="is-numeric">{formatNumber(c.failed)}</td>
                <td className="recent-campaigns__when">{timeAgo(c.createdAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
