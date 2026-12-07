import "./EmptyState.css";

/** Friendly empty state: icon, heading, explanation and an optional action. */
export default function EmptyState({ icon: Icon, title, description, action, children }) {
  return (
    <div className="empty-state">
      {Icon && (
        <div className="empty-state__icon" aria-hidden="true">
          <Icon size={28} />
        </div>
      )}
      <h2 className="empty-state__title">{title}</h2>
      {description && <p className="empty-state__description">{description}</p>}
      {children}
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  );
}
