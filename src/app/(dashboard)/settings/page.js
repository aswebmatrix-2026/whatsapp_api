import Link from "next/link";
import { Smartphone, SlidersHorizontal, ChevronRight } from "lucide-react";
import PageHeader from "@/components/common/PageHeader";
import { Card, CardBody } from "@/components/common/Card";
import "./settings.css";

export const metadata = { title: "Settings" };

const SETTINGS_LINKS = [
  { href: "/settings/whatsapp", title: "WhatsApp Settings", description: "Connection details for the Meta WhatsApp Cloud API.", icon: Smartphone },
  { href: "/settings/general", title: "General Settings", description: "Workspace name, timezone and defaults.", icon: SlidersHorizontal },
];

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Configure your workspace and WhatsApp connection." />
      <ul className="settings-links">
        {SETTINGS_LINKS.map(({ href, title, description, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="settings-links__item">
              <span className="settings-links__icon" aria-hidden="true"><Icon size={22} /></span>
              <span className="settings-links__text">
                <span className="settings-links__title">{title}</span>
                <span className="settings-links__description">{description}</span>
              </span>
              <ChevronRight size={18} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
