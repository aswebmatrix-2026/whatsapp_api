"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { SEGMENT_LABELS } from "@/constants/navigation";
import "./Breadcrumbs.css";

/** Builds the trail from the URL: /campaigns/create => Home / Campaigns / Create Campaign */
export default function Breadcrumbs() {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);

  const crumbs = segments.map((segment, index) => ({
    label: SEGMENT_LABELS[segment] ?? (/^[a-f0-9]{24}$/i.test(segment) ? "Details" : segment),
    href: `/${segments.slice(0, index + 1).join("/")}`,
  }));

  const items = [{ label: "Home", href: "/dashboard" }, ...crumbs];

  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <ol className="breadcrumbs__list">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li className="breadcrumbs__item" key={`${item.href}-${index}`}>
              {isLast ? (
                <span className="breadcrumbs__current" aria-current="page">{item.label}</span>
              ) : (
                <>
                  <Link href={item.href} className="breadcrumbs__link">{item.label}</Link>
                  <ChevronRight size={14} aria-hidden="true" className="breadcrumbs__separator" />
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
