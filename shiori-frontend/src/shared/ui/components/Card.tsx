import type { ElementType, HTMLAttributes, ReactNode } from "react";
import { cn } from "../cn";

interface Props extends HTMLAttributes<HTMLElement> {
  children: ReactNode;
  as?: ElementType;
}

/** A bordered surface. Separation comes from the border, not a shadow; it does not move on hover. */
const Card = ({ children, className, as: Tag = "div", ...rest }: Props) => (
  <Tag className={cn("rounded-panel border border-line bg-surface p-5", className)} {...rest}>
    {children}
  </Tag>
);

export default Card;
