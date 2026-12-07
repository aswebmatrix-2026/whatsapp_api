import { Menu } from "lucide-react";
import Breadcrumbs from "./Breadcrumbs";
import NotificationButton from "./NotificationButton";
import UserProfile from "./UserProfile";
import "./Topbar.css";

export default function Topbar({ onMenuClick, menuOpen, admin }) {
  return (
    <header className="topbar">
      <button
        type="button"
        className="topbar__menu"
        onClick={onMenuClick}
        aria-label="Open navigation"
        aria-controls="app-sidebar"
        aria-expanded={menuOpen}
      >
        <Menu size={22} aria-hidden="true" />
      </button>

      <div className="topbar__breadcrumbs">
        <Breadcrumbs />
      </div>

      <div className="topbar__actions">
        <NotificationButton />
        <UserProfile admin={admin} />
      </div>
    </header>
  );
}
