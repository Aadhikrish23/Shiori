import type { ButtonHTMLAttributes, ReactNode } from "react";
import { buttonClasses } from "../buttonClasses";
import type { ButtonVariant } from "../buttonClasses";
import Spinner from "./Spinner";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  /** Shows a spinner, sets aria-busy and blocks clicks. Keep the label: say what is happening in it. */
  loading?: boolean;
}

const Button = ({
  children,
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className,
  type = "button",
  onClick,
  ...rest
}: Props) => (
  <button
    type={type}
    disabled={disabled}
    aria-busy={loading || undefined}
    // While loading the button stays enabled-looking (full-contrast label) but ignores clicks.
    onClick={loading ? (e) => e.preventDefault() : onClick}
    className={buttonClasses(variant, size, className)}
    {...rest}
  >
    {loading && <Spinner decorative size={14} />}
    {children}
  </button>
);

export default Button;
