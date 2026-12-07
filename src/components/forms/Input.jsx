import { cn } from "@/lib/utils/classNames";
import FormField, { describedBy } from "./FormField";

export default function Input({ id, label, hint, error, required, className, type = "text", ...rest }) {
  return (
    <FormField id={id} label={label} hint={hint} error={error} required={required} className={className}>
      <input
        id={id}
        type={type}
        required={required}
        className={cn("form-control", error && "form-control--error")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { hint, error })}
        {...rest}
      />
    </FormField>
  );
}
