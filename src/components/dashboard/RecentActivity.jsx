import { cn } from "@/lib/utils/classNames";
import { timeAgo } from "@/lib/utils/format";
import "./RecentActivity.css";

export default function RecentActivity({ items }) {
  return (
    <ul className="activity">
      {items.map((item) => (
        <li className="activity__item" key={item.id}>
          <span className={cn("activity__dot", `activity__dot--${item.tone}`)} aria-hidden="true" />
          <div>
            <p className="activity__text">{item.description}</p>
            <p className="activity__time">{timeAgo(item.createdAt)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}
