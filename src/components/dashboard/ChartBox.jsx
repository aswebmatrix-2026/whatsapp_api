"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/common/Loader";
import "./ChartBox.css";

/** Recharts measures the DOM, so charts render only after mounting. Height comes from CSS. */
export default function ChartBox({ children, label, tall = false }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div className={tall ? "chart-box chart-box--tall" : "chart-box"} role="img" aria-label={label}>
      {mounted ? children : <Skeleton height="100%" />}
    </div>
  );
}
