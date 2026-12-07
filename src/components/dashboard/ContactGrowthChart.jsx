"use client";

import { Area, Bar, CartesianGrid, ComposedChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartBox from "./ChartBox";
import { CHART_COLORS } from "@/constants/dashboard";
import { bucketLabel, formatNumber } from "@/lib/utils/format";

export default function ContactGrowthChart({ data, bucket }) {
  const rows = data.map((row) => ({ ...row, label: bucketLabel(row.key, bucket) }));
  return (
    <ChartBox label="Chart of total contacts and new contacts over time">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id="growthFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART_COLORS.primary} stopOpacity={0.25} />
              <stop offset="100%" stopColor={CHART_COLORS.primary} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: CHART_COLORS.axis, fontSize: 12 }} minTickGap={16} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={44} tick={{ fill: CHART_COLORS.axis, fontSize: 12 }} tickFormatter={formatNumber} />
          <Tooltip formatter={(v) => formatNumber(v)} contentStyle={{ borderRadius: 10, border: "1px solid #e5e7eb", fontSize: 13 }} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 13 }} />
          <Area type="monotone" dataKey="total" name="Total contacts" stroke={CHART_COLORS.primary} strokeWidth={2.5} fill="url(#growthFill)" />
          <Bar dataKey="newContacts" name="New contacts" fill={CHART_COLORS.read} radius={[3, 3, 0, 0]} maxBarSize={18} />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartBox>
  );
}
