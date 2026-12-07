"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import ChartBox from "./ChartBox";
import { CAMPAIGN_STATUS_META } from "@/constants/dashboard";
import { formatNumber } from "@/lib/utils/format";
import "./StatusDistributionChart.css";

export default function StatusDistributionChart({ data }) {
  const rows = data.map((d) => ({ ...d, name: CAMPAIGN_STATUS_META[d.status]?.label ?? d.status, color: CAMPAIGN_STATUS_META[d.status]?.color ?? "#94a3b8" }));
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  return (
    <div className="status-dist">
      <ChartBox label="Donut chart of campaigns by status">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={rows} dataKey="count" nameKey="name" innerRadius="58%" outerRadius="85%" paddingAngle={2} stroke="none">
              {rows.map((r) => <Cell key={r.status} fill={r.color} />)}
            </Pie>
            <Tooltip formatter={(v, n) => [formatNumber(v), n]} contentStyle={{ borderRadius: 10, border: "1px solid #e5e7eb", fontSize: 13 }} />
          </PieChart>
        </ResponsiveContainer>
      </ChartBox>
      <ul className="status-dist__legend">
        {rows.map((r) => (
          <li key={r.status}>
            <span className="status-dist__dot" style={{ background: r.color }} aria-hidden="true" />
            <span className="status-dist__name">{r.name}</span>
            <span className="status-dist__count">{formatNumber(r.count)} <small>({Math.round((r.count / total) * 100)}%)</small></span>
          </li>
        ))}
      </ul>
    </div>
  );
}
