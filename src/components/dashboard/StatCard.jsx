import { formatNumber } from "@/lib/utils/format";
import { Skeleton } from "@/components/common/Loader";
import { cn } from "@/lib/utils/classNames";
import "./StatCard.css";

/** One metric. tone: primary | info | warning | danger | neutral */
export default function StatCard({ label, value, hint, icon: Icon, tone = "primary", loading = false, error = false }) {
  return (
    <article className="stat-card">
      <div className={cn("stat-card__icon", `stat-card__icon--${tone}`)} aria-hidden="true"><Icon size={22} /></div>
      <div className="stat-card__content">
        <p className="stat-card__label">{label}</p>
        {loading ? (
          <Skeleton height={30} width={90} />
        ) : (
          <p className="stat-card__value">{error ? "-" : formatNumber(value)}</p>
        )}
        {loading ? <Skeleton height={14} width={120} /> : hint && <p className="stat-card__hint">{error ? "Unavailable" : hint}</p>}
      </div>
    </article>
  );
}
