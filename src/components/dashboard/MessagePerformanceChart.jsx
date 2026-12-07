"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartBox from "./ChartBox";
import { CHART_COLORS } from "@/constants/dashboard";
import { bucketLabel, formatNumber } from "@/lib/utils/format";

const SERIES = [["sent", "Sent"], ["delivered", "Delivered"], ["read", "Read"], ["failed", "Failed"]];

export default function MessagePerformanceChart({ data, bucket }) {
  const rows = data.map((row) => ({ ...row, label: bucketLabel(row.key, bucket) }));
  return (
    <ChartBox label="Line chart of messages sent, delivered, read and failed over time" tall>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: CHART_COLORS.axis, fontSize: 12 }} minTickGap={16} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={44} tick={{ fill: CHART_COLORS.axis, fontSize: 12 }} tickFormatter={formatNumber} />
          <Tooltip formatter={(v) => formatNumber(v)} contentStyle={{ borderRadius: 10, border: "1px solid #e5e7eb", fontSize: 13 }} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 13 }} />
          {SERIES.map(([key, name]) => <Line key={key} type="monotone" dataKey={key} name={name} stroke={CHART_COLORS[key]} strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} />)}
        </LineChart>
      </ResponsiveContainer>
    </ChartBox>
  );
}
