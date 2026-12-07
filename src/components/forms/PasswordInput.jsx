"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils/classNames";
import FormField, { describedBy } from "./FormField";

/** Password field with a show/hide toggle. */
export default function PasswordInput({ id, label, hint, error, required, className, ...rest }) {
  const [visible, setVisible] = useState(false);
  return (
    <FormField id={id} label={label} hint={hint} error={error} required={required} className={className}>
      <div className="password-input">
        <input
          id={id}
          type={visible ? "text" : "password"}
          required={required}
          className={cn("form-control", "password-input__control", error && "form-control--error")}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, { hint, error })}
          {...rest}
        />
        <button type="button" className="password-input__toggle" onClick={() => setVisible((v) => !v)} aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible}>
          {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
        </button>
      </div>
    </FormField>
  );
}
