import DashboardView from "@/components/dashboard/DashboardView";

export const metadata = { title: "Dashboard" };

// All numbers are loaded in the browser from /api/dashboard/* (authenticated, read from MongoDB).
export default function DashboardPage() {
  return <DashboardView />;
}
