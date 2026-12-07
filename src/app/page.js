import { redirect } from "next/navigation";

// Phase 1 has no authentication, so the root URL opens the dashboard directly.
export default function HomePage() {
  redirect("/dashboard");
}
