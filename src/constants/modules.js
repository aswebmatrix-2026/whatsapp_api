import {
  CalendarClock,
  ScrollText,
  ChartColumn,
} from "lucide-react";

/**
 * Describes every module that is not built yet. `dependsOn` names the
 * integration that must exist first, using the phase numbers from the project brief. Each page reads its own
 * entry and renders the shared <ModulePlaceholder />. When a module is
 * built, delete its entry and replace the page content.
 */
export const MODULES = {
  scheduled: {
    title: "Scheduled Campaigns",
    description: "See and manage campaigns that will send later.",
    icon: CalendarClock,
    dependsOn: "MongoDB (Phase 3) and Meta API (Phase 7)",
    features: ["Calendar and list views", "Reschedule or cancel", "Timezone-aware sending"],
  },
  messages: {
    title: "Message Logs",
    description: "Review the delivery status of every message.",
    icon: ScrollText,
    dependsOn: "Meta WhatsApp Cloud API (Phase 7)",
    features: ["Sent, delivered, read and failed statuses", "Filter by campaign or contact", "Failure reasons from WhatsApp"],
  },
  analytics: {
    title: "Analytics",
    description: "Measure delivery and engagement across campaigns.",
    icon: ChartColumn,
    dependsOn: "MongoDB (Phase 3) and Meta API (Phase 7)",
    features: ["Delivery and read rates", "Campaign comparison", "Date range reports"],
  },
};
