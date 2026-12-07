import { SearchX } from "lucide-react";
import EmptyState from "@/components/common/EmptyState";
import Button from "@/components/common/Button";
import "./not-found.css";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="not-found">
      <EmptyState
        icon={SearchX}
        title="Page not found"
        description="The page you are looking for does not exist or has been moved."
        action={<Button href="/dashboard">Go to dashboard</Button>}
      />
    </main>
  );
}
