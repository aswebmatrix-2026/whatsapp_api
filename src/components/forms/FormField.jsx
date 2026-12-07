import { cn } from "@/lib/utils/classNames";
import "./forms.css";

/** Label + control + hint/error wrapper shared by Input, Select and Textarea. */
export default function FormField({ id, label, hint, error, required, className, children }) {
  return (
    <div className={cn("form-field", className)}>
      {label && (
        <label className="form-field__label" htmlFor={id}>
          {label}
          {required && <span className="form-field__required" aria-hidden="true"> *</span>}
        </label>
      )}
      {children}
      {error ? (
        <p className="form-field__error" id={`${id}-error`} role="alert">{error}</p>
      ) : (
        hint && <p className="form-field__hint" id={`${id}-hint`}>{hint}</p>
      )}
    </div>
  );
}

/** aria-describedby value matching the hint/error ids rendered above. */
export function describedBy(id, { hint, error }) {
  if (error) return `${id}-error`;
  if (hint) return `${id}-hint`;
  return undefined;
}
