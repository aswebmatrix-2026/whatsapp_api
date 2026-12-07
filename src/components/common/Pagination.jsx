import { ChevronLeft, ChevronRight } from "lucide-react";
import "./Pagination.css";

const SIZES = [10, 25, 50, 100];

export default function Pagination({ pagination, onPage, onLimit, label = "items" }) {
  if (!pagination || pagination.total === 0) return null;
  const { page, totalPages, total, limit } = pagination;
  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return (
    <nav className="pagination" aria-label="Pagination">
      <p className="pagination__info">{from}-{to} of {total} {label}</p>
      <div className="pagination__controls">
        {onLimit && (
          <label className="pagination__size">Per page
            <select className="form-control" value={limit} onChange={(e) => onLimit(Number(e.target.value))}>{SIZES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
          </label>
        )}
        <button type="button" className="pagination__btn" onClick={() => onPage(page - 1)} disabled={!pagination.hasPrev} aria-label="Previous page"><ChevronLeft size={18} aria-hidden="true" /></button>
        <span className="pagination__page">Page {page} of {totalPages}</span>
        <button type="button" className="pagination__btn" onClick={() => onPage(page + 1)} disabled={!pagination.hasNext} aria-label="Next page"><ChevronRight size={18} aria-hidden="true" /></button>
      </div>
    </nav>
  );
}
