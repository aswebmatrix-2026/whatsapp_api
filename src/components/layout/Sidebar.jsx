"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MessageCircle, X } from "lucide-react";
import { NAV_SECTIONS, NAV_ITEMS } from "@/constants/navigation";
import { APP_NAME } from "@/constants/app";
import { cn } from "@/lib/utils/classNames";
import "./Sidebar.css";

/** The best match is the nav item with the longest href that prefixes the path. */
function getActiveHref(pathname) {
  const matches = NAV_ITEMS.filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
  matches.sort((a, b) => b.href.length - a.href.length);
  return matches[0]?.href;
}

export default function Sidebar({ open, onClose }) {
  const pathname = usePathname();
  const activeHref = getActiveHref(pathname);

  return (
    <aside id="app-sidebar" className={cn("sidebar", open && "sidebar--open")} aria-label="Main navigation">
      <div className="sidebar__brand">
        <Link href="/dashboard" className="sidebar__logo" aria-label={`${APP_NAME} home`}>
          <span className="sidebar__logo-mark" aria-hidden="true">
            <MessageCircle size={20} />
          </span>
          <span className="sidebar__logo-text">{APP_NAME}</span>
        </Link>
        <button type="button" className="sidebar__close" onClick={onClose} aria-label="Close navigation">
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <nav className="sidebar__nav">
        {NAV_SECTIONS.map((section) => (
          <div className="sidebar__section" key={section.title}>
            <p className="sidebar__section-title">{section.title}</p>
            <ul className="sidebar__list">
              {section.items.map(({ label, href, icon: Icon }) => {
                const active = href === activeHref;
                return (
                  <li key={href}>
                    <Link href={href} className={cn("sidebar__link", active && "sidebar__link--active")} aria-current={active ? "page" : undefined}>
                      <Icon size={18} aria-hidden="true" />
                      <span>{label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
