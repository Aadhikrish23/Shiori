import { cn } from "../cn";

/** Placeholder block for content that is loading. Size it with className (for example "h-24"). */
const Skeleton = ({ className = "" }: { className?: string }) => (
  <div aria-hidden="true" className={cn("skeleton", className)} />
);

export default Skeleton;
