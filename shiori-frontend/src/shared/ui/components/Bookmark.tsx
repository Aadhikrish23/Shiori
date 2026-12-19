import { cn } from "../cn";

/** The bookmark ribbon: marks "you are here" (current navigation item, selected message). Decorative. */
const Bookmark = ({ className }: { className?: string }) => (
  <svg
    width="8"
    height="14"
    viewBox="0 0 8 14"
    aria-hidden="true"
    focusable="false"
    className={cn("shrink-0 fill-accent", className)}
  >
    <path d="M0 0h8v14L4 10.5 0 14z" />
  </svg>
);

export default Bookmark;
