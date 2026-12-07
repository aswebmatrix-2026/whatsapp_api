"use client";

import { Toaster } from "react-hot-toast";

/** Mounts the toast container once for the whole app. */
export default function ToasterProvider() {
  return (
    <Toaster
      position="top-right"
      toastOptions={{
        duration: 4000,
        style: { borderRadius: "10px", border: "1px solid #e5e7eb", color: "#1f2937" },
        success: { iconTheme: { primary: "#16a34a", secondary: "#fff" } },
      }}
    />
  );
}
