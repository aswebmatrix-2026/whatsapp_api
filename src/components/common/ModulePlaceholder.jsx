import { Card, CardBody } from "./Card";
import EmptyState from "./EmptyState";
import StatusBadge from "./StatusBadge";
import "./ModulePlaceholder.css";

/**
 * Shown on pages that are part of the navigation but not built yet.
 * It deliberately has no buttons, so nothing looks clickable without working.
 */
export default function ModulePlaceholder({ module }) {
  const { icon, title, description, dependsOn, features } = module;

  return (
    <Card>
      <CardBody>
        <EmptyState icon={icon} title={`${title} is not built yet`} description={description}>
          <div className="module-placeholder__status">
            <StatusBadge tone="warning">Waiting on {dependsOn}</StatusBadge>
          </div>
          {features?.length > 0 && (
            <div className="module-placeholder__features">
              <p className="module-placeholder__features-title">Planned for this page</p>
              <ul className="module-placeholder__list">
                {features.map((feature) => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
            </div>
          )}
        </EmptyState>
      </CardBody>
    </Card>
  );
}
