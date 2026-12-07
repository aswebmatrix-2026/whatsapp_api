import { cn } from "@/lib/utils/classNames";
import "./StatusBadge.css";

/** Small coloured pill. tone: success | info | warning | danger | neutral */
export default function StatusBadge({ children, tone = "neutral", className }) {
  return <span className={cn("badge", `badge--${tone}`, className)}>{children}</span>;
}
