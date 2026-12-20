import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { LinkProps } from "react-router-dom";
import { buttonClasses } from "../buttonClasses";
import type { ButtonVariant } from "../buttonClasses";

interface Props extends Omit<LinkProps, "className" | "children"> {
  children: ReactNode;
  variant?: ButtonVariant;
  size?: "sm" | "md";
  className?: string;
}

/** A link to another page of the app that looks and sizes like a Button (same touch size, same focus ring). */
const LinkButton = ({ children, variant = "primary", size = "md", className, ...rest }: Props) => (
  <Link className={buttonClasses(variant, size, className)} {...rest}>
    {children}
  </Link>
);

export default LinkButton;
