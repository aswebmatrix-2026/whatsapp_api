"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import Button from "@/components/common/Button";
import { apiFetch } from "@/lib/api/client";
import { notify } from "@/lib/utils/notify";

/** Signs out on the server (deletes the session) and clears the cookie, then does a full page load. */
export default function LogoutButton({ variant = "secondary", className, children = "Sign out" }) {
  const [loading, setLoading] = useState(false);

  async function logout() {
    setLoading(true);
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      window.location.assign("/login");
    } catch {
      notify.error("Could not sign out. Please try again.");
      setLoading(false);
    }
  }

  return (
    <Button variant={variant} icon={LogOut} loading={loading} onClick={logout} className={className}>
      {children}
    </Button>
  );
}
