"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import Sidebar from "./Sidebar";
import Topbar from "./Topbar";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useBodyScrollLock } from "@/hooks/useBodyScrollLock";
import "./DashboardShell.css";

/** Owns the mobile-sidebar state and arranges sidebar, topbar and content. */
export default function DashboardShell({ children, admin }) {
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const openSidebar = useCallback(() => setSidebarOpen(true), []);

  // Close the mobile sidebar after navigating.
  useEffect(() => {
    closeSidebar();
  }, [pathname, closeSidebar]);

  useEscapeKey(closeSidebar, sidebarOpen);
  useBodyScrollLock(sidebarOpen);

  return (
    <div className="shell">
      <a className="shell__skip-link" href="#main-content">Skip to main content</a>
      <Sidebar open={sidebarOpen} onClose={closeSidebar} />
      {sidebarOpen && <div className="shell__overlay" onClick={closeSidebar} aria-hidden="true" />}
      <div className="shell__body">
        <Topbar onMenuClick={openSidebar} menuOpen={sidebarOpen} admin={admin} />
        <main id="main-content" className="shell__main" tabIndex={-1}>
          <div className="shell__content">{children}</div>
        </main>
      </div>
    </div>
  );
}
