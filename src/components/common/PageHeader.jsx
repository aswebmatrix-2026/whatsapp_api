import "./PageHeader.css";

/** Title block shown at the top of every dashboard page. */
export default function PageHeader({ title, description, actions }) {
  return (
    <div className="page-header">
      <div className="page-header__text">
        <h1 className="page-header__title">{title}</h1>
        {description && <p className="page-header__description">{description}</p>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </div>
  );
}
