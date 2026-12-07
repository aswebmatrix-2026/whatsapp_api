import { cn } from "@/lib/utils/classNames";
import FormField, { describedBy } from "./FormField";

export default function Textarea({ id, label, hint, error, required, className, rows = 4, ...rest }) {
  return (
    <FormField id={id} label={label} hint={hint} error={error} required={required} className={className}>
      <textarea
        id={id}
        rows={rows}
        required={required}
        className={cn("form-control", "form-control--textarea", error && "form-control--error")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { hint, error })}
        {...rest}
      />
    </FormField>
  );
}
