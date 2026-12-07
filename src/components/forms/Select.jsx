import { cn } from "@/lib/utils/classNames";
import FormField, { describedBy } from "./FormField";

/** options: [{ value, label }] */
export default function Select({ id, label, hint, error, required, className, options = [], ...rest }) {
  return (
    <FormField id={id} label={label} hint={hint} error={error} required={required} className={className}>
      <select
        id={id}
        required={required}
        className={cn("form-control", "form-control--select", error && "form-control--error")}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, { hint, error })}
        {...rest}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FormField>
  );
}
