"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import ChartBox from "./ChartBox";
import { CHART_COLORS } from "@/constants/dashboard";
import { formatNumber } from "@/lib/utils/format";

const short = (name) => name.replace(/^\[DEMO\]\s*/, "").slice(0, 14) + (name.length > 14 ? "…" : "");

export default function CampaignPerformanceChart({ data }) {
  const rows = data.map((c) => ({ ...c, label: short(c.name) }));
  return (
    <ChartBox label="Bar chart comparing sent, delivered, read and failed messages for recent campaigns">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={CHART_COLORS.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: CHART_COLORS.axis, fontSize: 11 }} interval={0} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} tick={{ fill: CHART_COLORS.axis, fontSize: 12 }} />
          <Tooltip cursor={{ fill: "#f1f5f9" }} labelFormatter={(_l, p) => p?.[0]?.payload?.name} formatter={(v) => formatNumber(v)} contentStyle={{ borderRadius: 10, border: "1px solid #e5e7eb", fontSize: 13 }} />
          <Legend iconType="circle" wrapperStyle={{ fontSize: 13 }} />
          <Bar dataKey="sent" name="Sent" fill={CHART_COLORS.sent} radius={[4, 4, 0, 0]} />
          <Bar dataKey="delivered" name="Delivered" fill={CHART_COLORS.delivered} radius={[4, 4, 0, 0]} />
          <Bar dataKey="read" name="Read" fill={CHART_COLORS.read} radius={[4, 4, 0, 0]} />
          <Bar dataKey="failed" name="Failed" fill={CHART_COLORS.failed} radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </ChartBox>
  );
}
