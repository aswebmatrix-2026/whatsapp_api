import DashboardShell from "@/components/layout/DashboardShell";
import { requireAdmin, serializeAdmin } from "@/lib/auth/dal";

// Server-side check on every render of the dashboard shell. Invalid or revoked sessions go to /login.
export default async function DashboardLayout({ children }) {
  const admin = await requireAdmin();
  return <DashboardShell admin={serializeAdmin(admin)}>{children}</DashboardShell>;
}
