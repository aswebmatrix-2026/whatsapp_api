"use client";

import { useCallback, useRef, useState } from "react";
import { Bell, BellOff } from "lucide-react";
import { useClickOutside } from "@/hooks/useClickOutside";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import "./NotificationButton.css";

/**
 * Opens a small panel. There are no notifications in Phase 1, so the panel
 * honestly says so instead of showing fake items.
 */
export default function NotificationButton() {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  const close = useCallback(() => setOpen(false), []);
  useClickOutside(wrapperRef, close, open);
  useEscapeKey(close, open);

  return (
    <div className="notifications" ref={wrapperRef}>
      <button
        type="button"
        className="notifications__trigger"
        onClick={() => setOpen((value) => !value)}
        aria-label="Notifications"
        aria-haspopup="true"
        aria-expanded={open}
      >
        <Bell size={20} aria-hidden="true" />
      </button>

      {open && (
        <div className="notifications__panel" role="region" aria-label="Notifications">
          <p className="notifications__title">Notifications</p>
          <div className="notifications__empty">
            <BellOff size={24} aria-hidden="true" />
            <p>No notifications yet</p>
            <p className="notifications__empty-hint">Delivery and campaign alerts will appear here once messaging is connected.</p>
          </div>
        </div>
      )}
    </div>
  );
}
