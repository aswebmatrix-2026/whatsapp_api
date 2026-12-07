import { cn } from "@/lib/utils/classNames";
import "./Card.css";

/** Rounded white surface. Compose with CardHeader and CardBody. */
export function Card({ children, className, as: Tag = "section", ...rest }) {
  return (
    <Tag className={cn("card", className)} {...rest}>
      {children}
    </Tag>
  );
}

export function CardHeader({ title, subtitle, action, titleId }) {
  return (
    <header className="card__header">
      <div className="card__heading">
        <h2 className="card__title" id={titleId}>{title}</h2>
        {subtitle && <p className="card__subtitle">{subtitle}</p>}
      </div>
      {action && <div className="card__action">{action}</div>}
    </header>
  );
}

export function CardBody({ children, className }) {
  return <div className={cn("card__body", className)}>{children}</div>;
}
