import { TriangleAlert } from "lucide-react";
import { Skeleton } from "./Loader";
import EmptyState from "./EmptyState";
import Button from "./Button";
import "./SectionState.css";

/**
 * Handles the four states every data block has: loading, error, empty and content.
 * `loading` only shows the skeleton on the first load; refreshes keep the old content visible.
 */
export default function SectionState({ loading, error, onRetry, isEmpty, empty, skeletonHeight = 240, rows = 1, children }) {
  if (loading) {
    return (
      <div role="status" aria-label="Loading" className="section-state__loading">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} height={skeletonHeight} />
        ))}
      </div>
    );
  }
  if (error) {
    return (
      <EmptyState icon={TriangleAlert} title="Could not load this section" description={error} action={onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>} />
    );
  }
  if (isEmpty) return empty;
  return children;
}
