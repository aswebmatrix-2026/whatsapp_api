import {
  LayoutDashboard,
  Users,
  UsersRound,
  Megaphone,
  CirclePlus,
  Images,
  MessageSquareText,
  CalendarClock,
  Inbox,
  Webhook,
  ScrollText,
  ChartColumn,
  Smartphone,
  SlidersHorizontal,
} from "lucide-react";

/**
 * Sidebar structure. Every item links to a real route that exists in
 * src/app/(dashboard). Add new items here and the sidebar and the
 * breadcrumbs pick them up automatically.
 */
export const NAV_SECTIONS = [
  {
    title: "Overview",
    items: [{ label: "Dashboard", href: "/dashboard", icon: LayoutDashboard }],
  },
  {
    title: "Audience",
    items: [
      { label: "Contacts", href: "/contacts", icon: Users },
      { label: "Groups", href: "/groups", icon: UsersRound },
    ],
  },
  {
    title: "Messaging",
    items: [
      { label: "Campaigns", href: "/campaigns", icon: Megaphone },
      { label: "Create Campaign", href: "/campaigns/create", icon: CirclePlus },
      { label: "Media Library", href: "/media", icon: Images },
      { label: "Templates", href: "/templates", icon: MessageSquareText },
      { label: "Scheduled Campaigns", href: "/scheduled", icon: CalendarClock },
      { label: "Inbox", href: "/inbox", icon: Inbox },
      { label: "Message Logs", href: "/messages", icon: ScrollText },
    ],
  },
  {
    title: "Insights",
    items: [{ label: "Analytics", href: "/analytics", icon: ChartColumn }],
  },
  {
    title: "Configuration",
    items: [
      { label: "WhatsApp Settings", href: "/settings/whatsapp", icon: Smartphone },
      { label: "Webhook Events", href: "/webhooks", icon: Webhook },
      { label: "General Settings", href: "/settings/general", icon: SlidersHorizontal },
    ],
  },
];

export const NAV_ITEMS = NAV_SECTIONS.flatMap((section) => section.items);

/** Labels for each URL segment, used by the breadcrumb trail. */
export const SEGMENT_LABELS = {
  dashboard: "Dashboard",
  contacts: "Contacts",
  groups: "Groups",
  campaigns: "Campaigns",
  create: "Create Campaign",
  media: "Media Library",
  templates: "Templates",
  scheduled: "Scheduled Campaigns",
  messages: "Message Logs",
  inbox: "Inbox",
  webhooks: "Webhook Events",
  analytics: "Analytics",
  settings: "Settings",
  whatsapp: "WhatsApp Settings",
  general: "General Settings",
  profile: "My Profile",
  import: "Import",
  new: "New template",
  edit: "Edit",
  suppression: "Suppression list",
};
