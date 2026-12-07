"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils/classNames";
import "./Contacts.css";

const TABS = [{ href: "/contacts", label: "All contacts" }, { href: "/contacts/import", label: "Import" }, { href: "/contacts/suppression", label: "Suppression list" }];

export default function ContactsTabs() {
  const pathname = usePathname();
  return (
    <nav className="tabs" aria-label="Contacts sections">
      {TABS.map((t) => <Link key={t.href} href={t.href} className={cn("tabs__tab", pathname === t.href && "is-active")} aria-current={pathname === t.href ? "page" : undefined}>{t.label}</Link>)}
    </nav>
  );
}
