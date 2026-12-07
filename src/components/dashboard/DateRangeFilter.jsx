"use client";

import { useState } from "react";
import Button from "@/components/common/Button";
import { RANGE_OPTIONS } from "@/constants/dashboard";
import { cn } from "@/lib/utils/classNames";
import "./DateRangeFilter.css";

const todayYmd = () => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Preset ranges plus a custom from/to picker. `value` = { range, from, to }. */
export default function DateRangeFilter({ value, onChange, disabled }) {
  const [custom, setCustom] = useState({ from: value.from || "", to: value.to || "" });
  const [showCustom, setShowCustom] = useState(value.range === "custom");
  const max = todayYmd();

  const customError = !custom.from || !custom.to ? "" : custom.from > custom.to ? "Start date must be before the end date" : "";
  const canApply = custom.from && custom.to && !customError;

  return (
    <div className="range-filter">
      <div className="range-filter__group" role="group" aria-label="Date range">
        {RANGE_OPTIONS.map((option) => (
          <button key={option.value} type="button" className={cn("range-filter__option", value.range === option.value && "is-active")} aria-pressed={value.range === option.value} disabled={disabled} onClick={() => { setShowCustom(false); onChange({ range: option.value }); }}>
            {option.label}
          </button>
        ))}
        <button type="button" className={cn("range-filter__option", (value.range === "custom" || showCustom) && "is-active")} aria-pressed={value.range === "custom"} aria-expanded={showCustom} onClick={() => setShowCustom((v) => !v)}>
          Custom
        </button>
      </div>

      {showCustom && (
        <div className="range-filter__custom">
          <label>From <input type="date" className="form-control" value={custom.from} max={max} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
          <label>To <input type="date" className="form-control" value={custom.to} max={max} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
          <Button size="sm" disabled={!canApply || disabled} onClick={() => onChange({ range: "custom", from: custom.from, to: custom.to })}>Apply</Button>
          {customError && <p className="range-filter__error" role="alert">{customError}</p>}
        </div>
      )}
    </div>
  );
}
