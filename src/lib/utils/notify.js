import toast from "react-hot-toast";

/**
 * Thin wrapper around react-hot-toast so the rest of the app never imports
 * the library directly. Swap the implementation here if the library changes.
 * The <Toaster /> is mounted once in the root layout.
 */
export const notify = {
  success: (message) => toast.success(message),
  error: (message) => toast.error(message),
  info: (message) => toast(message),
};
