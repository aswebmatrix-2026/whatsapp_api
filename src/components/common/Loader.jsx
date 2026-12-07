import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils/classNames";
import "./Loader.css";

/** Spinner with an accessible status message. */
export function LoadingSpinner({ label = "Loading", size = 28, className }) {
  return (
    <div className={cn("loader", className)} role="status" aria-live="polite">
      <LoaderCircle className="loader__icon" size={size} aria-hidden="true" />
      <span className="loader__label">{label}</span>
    </div>
  );
}

/** Grey placeholder block shown while content loads. Size is set via CSS variables. */
export function Skeleton({ height = 16, width = "100%", className }) {
  const toCss = (value) => (typeof value === "number" ? `${value}px` : value);
  return (
    <span
      className={cn("skeleton", className)}
      style={{ "--skeleton-h": toCss(height), "--skeleton-w": toCss(width) }}
      aria-hidden="true"
    />
  );
}
