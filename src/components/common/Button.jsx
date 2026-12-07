import Link from "next/link";
import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils/classNames";
import "./Button.css";

/**
 * Reusable button. Renders a Next.js <Link> when `href` is given,
 * otherwise a <button>.
 * variant: primary | secondary | ghost | danger     size: sm | md | lg
 */
export default function Button({
  children,
  variant = "primary",
  size = "md",
  icon: Icon,
  loading = false,
  disabled = false,
  href,
  type = "button",
  className,
  ...rest
}) {
  const classes = cn("btn", `btn--${variant}`, `btn--${size}`, className);
  const content = (
    <>
      {loading ? (
        <LoaderCircle className="btn__icon btn__spinner" size={18} aria-hidden="true" />
      ) : (
        Icon && <Icon className="btn__icon" size={18} aria-hidden="true" />
      )}
      <span>{children}</span>
    </>
  );

  if (href && !disabled) {
    return (
      <Link href={href} className={classes} {...rest}>
        {content}
      </Link>
    );
  }

  return (
    <button type={type} className={classes} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {content}
    </button>
  );
}
